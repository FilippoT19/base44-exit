import { useState } from 'react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');

  async function signIn(event) {
    event.preventDefault();
    try {
      await base44.auth.loginViaEmailPassword(email, password);
      window.location.href = '/MyRentals';
    } catch (problem) {
      setMessage('That email and password do not match.');
    }
  }

  async function forgot() {
    await base44.auth.resetPasswordRequest(email);
    setMessage('Check your inbox for a link to choose a new password.');
  }

  return (
    <main>
      <h1>Sign in</h1>
      <form onSubmit={signIn}>
        <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email" />
        <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password" />
        <Button type="submit">Sign in</Button>
      </form>
      <Button onClick={() => base44.auth.loginWithProvider('google', '/MyRentals')}>Continue with Google</Button>
      <Button onClick={forgot} disabled={!email}>Forgot your password?</Button>
      {message && <p role="status">{message}</p>}
    </main>
  );
}
