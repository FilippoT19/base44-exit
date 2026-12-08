import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';
import Stripe from 'npm:stripe@14.21.0';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY'));

// Called by the payment provider when a payment goes through. Nothing inside the app calls it.
Deno.serve(async (req) => {
  const signature = req.headers.get('stripe-signature');
  const payload = await req.text();

  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(payload, signature, Deno.env.get('STRIPE_WEBHOOK_SECRET'));
  } catch (error) {
    return Response.json({ error: `Bad signature: ${error.message}` }, { status: 400 });
  }

  if (event.type === 'checkout.session.completed') {
    const base44 = createClientFromRequest(req);
    const rentalId = event.data.object.metadata?.rental_id;
    if (rentalId) {
      await base44.asServiceRole.entities.Rental.update(rentalId, { paid: true, status: 'booked' });
    }
  }

  return Response.json({ received: true });
});
