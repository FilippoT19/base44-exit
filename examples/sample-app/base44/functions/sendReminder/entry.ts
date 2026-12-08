import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';

// Runs every morning: emails everyone whose rental starts tomorrow.
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const rentals = await base44.asServiceRole.entities.Rental.filter({ start_date: tomorrow, status: 'booked' });
    let sent = 0;
    for (const rental of rentals) {
      const [customer] = await base44.asServiceRole.entities.Customer.filter({ email: rental.customer_email });
      await base44.asServiceRole.integrations.Core.SendEmail({
        to: rental.customer_email,
        subject: 'Your bike is ready for tomorrow',
        body: `Hi ${customer?.full_name ?? 'there'}, your bike will be waiting at the shop tomorrow. Bring an ID and a smile.`,
      });
      sent += 1;
    }

    return Response.json({ sent });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
