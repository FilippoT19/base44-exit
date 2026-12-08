import { useEffect, useState } from 'react';
import { base44 } from '@/api/base44Client';

export default function AdminOverview() {
  const [data, setData] = useState(null);

  useEffect(() => {
    base44.auth.me().then(async (me) => {
      if (me.role !== 'admin') {
        window.location.href = '/';
        return;
      }
      const [rentals, logs, settings, users, customers] = await Promise.all([
        base44.entities.Rental.list('-created_date', 200),
        base44.entities.MaintenanceLog.list('-performed_at', 20),
        base44.entities.AppSetting.list(),
        base44.entities.User.list(),
        base44.entities.Customer.list('-created_date', 500),
      ]);
      setData({ rentals, logs, settings, users, customers });
    });
  }, []);

  if (!data) return <p>Loading…</p>;

  const open = data.rentals.filter((rental) => rental.status === 'booked' || rental.status === 'active');
  const unpaid = data.rentals.filter((rental) => !rental.paid && rental.status !== 'cancelled');
  const shopName = data.settings.find((setting) => setting.key === 'shop_name')?.value;

  return (
    <main>
      <h1>{shopName ?? 'Shop'}: today</h1>
      <dl>
        <dt>Open rentals</dt>
        <dd>{open.length}</dd>
        <dt>Not paid yet</dt>
        <dd>{unpaid.length}</dd>
        <dt>Customers</dt>
        <dd>{data.customers.length}</dd>
        <dt>Accounts</dt>
        <dd>{data.users.length}</dd>
      </dl>

      <h2>Latest workshop jobs</h2>
      <ul>
        {data.logs.map((log) => (
          <li key={log.id}>
            {log.performed_at.slice(0, 10)}: {log.description} ({log.cost} €)
          </li>
        ))}
      </ul>
    </main>
  );
}
