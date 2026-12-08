export default function ReviewList({ reviews }) {
  if (reviews.length === 0) return <p>No reviews yet.</p>;

  return (
    <ul>
      {reviews.map((review) => (
        <li key={review.id}>
          <strong>{'★'.repeat(review.rating)}</strong>
          <span>{review.comment}</span>
          {(review.photos ?? []).map((photo) => (
            <img key={photo} src={photo} alt="" width="120" />
          ))}
        </li>
      ))}
    </ul>
  );
}
