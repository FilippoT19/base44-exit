import { useState } from 'react';
import { UploadFile } from '@/api/integrations';

export default function PhotoUpload({ label, accept = 'image/*', onUploaded }) {
  const [busy, setBusy] = useState(false);

  async function choose(event) {
    const file = event.target.files[0];
    if (!file) return;
    setBusy(true);
    try {
      const { file_url } = await UploadFile({ file });
      onUploaded(file_url);
    } finally {
      setBusy(false);
    }
  }

  return (
    <label>
      {busy ? 'Uploading…' : label}
      <input type="file" accept={accept} onChange={choose} disabled={busy} />
    </label>
  );
}
