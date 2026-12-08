import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';

// Runs when a review is created: asks the model whether staff should answer it today.
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { event, data } = await req.json();
    if (event?.type !== 'create' || !data?.comment) {
      return Response.json({ skipped: true });
    }

    const earlier = await base44.entities.Review.filter({ rental_id: data.rental_id });
    const verdict = await base44.integrations.Core.InvokeLLM({
      prompt: `Reply with the single word "urgent" or "fine". Does this bike rental review need an answer from staff today?\n\n${data.comment}`,
    });

    return Response.json({
      urgent: String(verdict).toLowerCase().includes('urgent'),
      reviews_for_this_rental: earlier.length,
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
