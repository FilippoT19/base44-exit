import { useEffect, useMemo, useState } from 'react';
import { base44 } from '@/api/base44Client';
import BikeCard from '@/components/BikeCard';

export default function Bikes() {
  const [bikes, setBikes] = useState([]);
  const [locations, setLocations] = useState([]);
  const [locationId, setLocationId] = useState('all');

  useEffect(() => {
    base44.entities.Bike.list('name').then(setBikes);
    base44.entities.Location.list().then(setLocations);
  }, []);

  const shown = useMemo(
    () => bikes.filter((bike) => bike.status !== 'retired' && (locationId === 'all' || bike.location_id === locationId)),
    [bikes, locationId],
  );

  return (
    <main>
      <h1>Our bikes</h1>
      <label>
        Shop
        <select value={locationId} onChange={(event) => setLocationId(event.target.value)}>
          <option value="all">All shops</option>
          {locations.map((location) => (
            <option key={location.id} value={location.id}>{location.name}</option>
          ))}
        </select>
      </label>

      <div className="grid">
        {shown.map((bike) => <BikeCard key={bike.id} bike={bike} />)}
      </div>
      {shown.length === 0 && <p>No bikes at this shop right now.</p>}
    </main>
  );
}
