import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { base44 } from '@/api/base44Client';
import SupportChat from '@/components/SupportChat';
import { pagesConfig } from './pages.config';

// The address customers were given. It changes on the day the app moves to its own domain.
const SHARE_URL = 'https://pedal-and-co.base44.app';

export default function App() {
  const { Pages, mainPage } = pagesConfig;
  const Main = Pages[mainPage];

  async function copyLink() {
    await navigator.clipboard.writeText(SHARE_URL);
  }

  return (
    <BrowserRouter>
      <header>
        <Link to="/">Pedal &amp; Co.</Link>
        <nav>
          <Link to="/Bikes">Bikes</Link>
          <Link to="/MyRentals">My rentals</Link>
          <Link to="/AdminOverview">Admin</Link>
        </nav>
        <button type="button" onClick={copyLink}>Copy link</button>
        <button type="button" onClick={() => base44.auth.logout()}>Sign out</button>
      </header>

      <Routes>
        <Route path="/" element={<Main />} />
        {Object.entries(Pages).map(([name, Page]) => (
          <Route key={name} path={`/${name}`} element={<Page />} />
        ))}
      </Routes>

      <SupportChat />
    </BrowserRouter>
  );
}
