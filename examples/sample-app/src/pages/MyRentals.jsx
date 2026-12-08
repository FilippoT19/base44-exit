import { useEffect, useState } from 'react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';

export default function MyRentals() {
  const [user, setUser] = useState(null);
  const [rentals, setRentals] = useState([]);
  const [phone, setPhone] = useState('');

  useEffect(() => {
    base44.auth.me()
      .then((me) => {
        setUser(me);
        setPhone(me.phone ?? '');
        return base44.entities.Rental.filter({ customer_email: me.email }, '-start_date', 50);
      })
      .then(setRentals)
      .catch(() => base44.auth.redirectToLogin(window.location.href));

    // Live updates: the desk marks a bike as returned and the list changes without a reload.
    const unsubscribe = base44.entities.Rental.subscribe((event) => {
      setRentals((current) => current.map((rental) => (rental.id === event.id ? { ...rental, ...event.data } : rental)));
    });
    return unsubscribe;
  }, []);

  async function cancel(rental) {
    await base44.entities.Rental.update(rental.id, { status: 'cancelled' });
  }

  async function savePhone() {
    await base44.auth.updateMe({ phone });
  }

  if (!user) return <p>Loading…</p>;

  return (
    <main>
      <h1>My rentals</h1>
      <ul>
        {rentals.map((rental) => (
          <li key={rental.id}>
            {rental.start_date} to {rental.end_date}: {rental.status}
            {rental.status === 'booked' && <Button onClick={() => cancel(rental)}>Cancel</Button>}
          </li>
        ))}
      </ul>

      <h2>Phone for pick-up day</h2>
      <input value={phone} onChange={(event) => setPhone(event.target.value)} />
      <Button onClick={savePhone}>Save</Button>
    </main>
  );
}
