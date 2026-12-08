import { Link } from 'react-router-dom';

export default function BikeCard({ bike }) {
  return (
    <article className="card">
      <img src={bike.photo_url} alt={bike.name} loading="lazy" />
      <h3>{bike.name}</h3>
      <p>{bike.model}</p>
      <p>{bike.daily_rate} € a day</p>
      <Link to={`/BikeDetail?id=${bike.id}`}>Details</Link>
    </article>
  );
}
