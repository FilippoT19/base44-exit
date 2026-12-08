import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';
import { toCents } from '../../shared/money.ts';

// Starts a card payment for one rental and returns the address of the payment page.
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) {
      return Response.json({ error: 'Please sign in first.' }, { status: 401 });
    }

    const { rentalId } = await req.json();
    const rental = await base44.asServiceRole.entities.Rental.get(rentalId);
    if (!rental || rental.customer_email !== user.email) {
      return Response.json({ error: 'Rental not found.' }, { status: 404 });
    }
    const bike = await base44.asServiceRole.entities.Bike.get(rental.bike_id);

    const origin = req.headers.get('origin');
    const form = new URLSearchParams({
      mode: 'payment',
      success_url: `${origin}/MyRentals?paid=${rental.id}`,
      cancel_url: `${origin}/Checkout?rental=${rental.id}`,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'eur',
      'line_items[0][price_data][unit_amount]': String(toCents(rental.total)),
      'line_items[0][price_data][product_data][name]': `Bike rental: ${bike.name}`,
      'metadata[rental_id]': rental.id,
    });

    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${Deno.env.get('STRIPE_SECRET_KEY')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form,
    });
    if (!res.ok) {
      return Response.json({ error: 'The payment provider refused the request.' }, { status: 502 });
    }

    const session = await res.json();
    return Response.json({ url: session.url });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
