import { createClient } from '@base44/sdk';

// The app id is not a secret: it is part of every address the app calls.
export const base44 = createClient({
  appId: '5f3e2d1c0b9a8f7e6d5c4b3a',
  requiresAuth: true,
});
