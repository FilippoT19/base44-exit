import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { base44 } from '@/api/base44Client';
import BikeCard from '@/components/BikeCard';

const LOGO = 'https://base44.app/api/apps/5f3e2d1c0b9a8f7e6d5c4b3a/files/public/5f3e2d1c0b9a8f7e6d5c4b3a/0c1d2e3f_logo.png';

export default function Home() {
  const [locations, setLocations] = useState([]);
  const [bikes, setBikes] = useState([]);

  useEffect(() => {
    base44.entities.Location.list().then(setLocations);
    base44.entities.Bike.filter({ status: 'available' }, '-created_date', 6).then(setBikes);
  }, []);

  return (
    <main>
      <img src={LOGO} alt="Pedal & Co." width="96" height="96" />
      <h1>Rent a bike by the day</h1>
      <p>Three shops, one booking. Pick a bike, pay online, ride tomorrow.</p>
      <Link to="/Bikes">See all bikes</Link>

      <h2>Ready today</h2>
      <div className="grid">
        {bikes.map((bike) => <BikeCard key={bike.id} bike={bike} />)}
      </div>

      <h2>Where to find us</h2>
      <ul>
        {locations.map((location) => (
          <li key={location.id}>
            <strong>{location.name}</strong>, {location.address}
          </li>
        ))}
      </ul>
    </main>
  );
}
