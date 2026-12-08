import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';

export default function Checkout() {
  const [params] = useSearchParams();
  const rentalId = params.get('rental');
  const [rental, setRental] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    base44.entities.Rental.get(rentalId).then(setRental);
  }, [rentalId]);

  async function pay() {
    try {
      const { data } = await base44.functions.invoke('createCheckout', { rentalId });
      window.location.href = data.url;
    } catch (problem) {
      setError('The payment page could not be opened. Please try again.');
    }
  }

  if (!rental) return <p>Loading…</p>;

  return (
    <main>
      <h1>Checkout</h1>
      <p>{rental.start_date} to {rental.end_date}</p>
      <p>Total: {rental.total} €</p>
      {rental.paid ? <p>Paid. See you at the shop!</p> : <Button onClick={pay}>Pay by card</Button>}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
