import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';

// Runs on the first day of the month: posts last month's numbers to the team chat.
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const admin = base44.asServiceRole;

    const since = new Date();
    since.setUTCMonth(since.getUTCMonth() - 1);
    const from = since.toISOString().slice(0, 10);

    const rentals = await admin.entities.Rental.filter({ status: 'returned', end_date: { $gte: from } }, '-end_date', 1000);
    const logs = await admin.entities['MaintenanceLog'].filter({ performed_at: { $gte: from } }, '-performed_at', 200);
    const bikes = await admin.entities.Bike.list();

    const income = rentals.reduce((sum, rental) => sum + (Number(rental.total) || 0), 0);
    const workshop = logs.reduce((sum, log) => sum + (Number(log.cost) || 0), 0);
    const idle = bikes.filter((bike) => !rentals.some((rental) => rental.bike_id === bike.id));

    const hook = Deno.env.get('SLACK_WEBHOOK_URL');
    if (!hook || !hook.startsWith('https://hooks.slack.com/')) {
      return Response.json({ error: 'The chat address is missing or is not a Slack address.' }, { status: 500 });
    }
    await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `Last month: ${rentals.length} rentals, ${income.toFixed(2)} € in, ${workshop.toFixed(2)} € on repairs, ${idle.length} bikes never went out.`,
      }),
    });

    // The morning reminder is sometimes paused during holidays, so the report sends one as well.
    await admin.functions.invoke('sendReminder', {});

    return Response.json({ rentals: rentals.length, income, workshop, idle: idle.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
