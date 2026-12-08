import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { base44 } from '@/api/base44Client';
import { Review } from '@/api/entities';
import PhotoUpload from '@/components/PhotoUpload';
import ReviewList from '@/components/ReviewList';
import { Button } from '@/components/ui/button';

const DAY = 24 * 60 * 60 * 1000;

export default function BikeDetail() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const bikeId = params.get('id');

  const [bike, setBike] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [dates, setDates] = useState({ start: '', end: '' });
  const [comment, setComment] = useState('');
  const [photos, setPhotos] = useState([]);

  useEffect(() => {
    base44.entities.Bike.get(bikeId).then(setBike);
    Review.filter({ rating: { $gte: 4 } }, '-created_date', 10).then(setReviews);
  }, [bikeId]);

  async function book() {
    const user = await base44.auth.me();
    const days = Math.max(1, Math.round((new Date(dates.end) - new Date(dates.start)) / DAY) + 1);
    const rental = await base44.entities.Rental.create({
      bike_id: bike.id,
      customer_email: user.email,
      start_date: dates.start,
      end_date: dates.end,
      total: days * bike.daily_rate,
      status: 'booked',
      extras: [],
      paid: false,
    });
    navigate(`/Checkout?rental=${rental.id}`);
  }

  async function sendReview() {
    const created = await Review.create({ rating: 5, comment, photos });
    setReviews([created, ...reviews]);
    setComment('');
    setPhotos([]);
  }

  if (!bike) return <p>Loading…</p>;

  return (
    <main>
      <h1>{bike.name}</h1>
      <img src={bike.photo_url} alt={bike.name} />
      <p>{bike.model}, {bike.daily_rate} € a day</p>

      <section>
        <h2>Book it</h2>
        <input type="date" value={dates.start} onChange={(event) => setDates({ ...dates, start: event.target.value })} />
        <input type="date" value={dates.end} onChange={(event) => setDates({ ...dates, end: event.target.value })} />
        <Button onClick={book} disabled={!dates.start || !dates.end}>Book and pay</Button>
      </section>

      <section>
        <h2>What riders say</h2>
        <ReviewList reviews={reviews} />
        <textarea value={comment} onChange={(event) => setComment(event.target.value)} placeholder="How was the ride?" />
        <PhotoUpload label="Add a photo" onUploaded={(url) => setPhotos([...photos, url])} />
        <Button onClick={sendReview} disabled={!comment}>Send review</Button>
      </section>
    </main>
  );
}
