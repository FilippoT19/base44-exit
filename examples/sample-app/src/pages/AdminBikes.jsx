import { useEffect, useState } from 'react';
import { base44 } from '@/api/base44Client';
import PhotoUpload from '@/components/PhotoUpload';
import { Button } from '@/components/ui/button';

const EMPTY = { name: '', model: '', daily_rate: 15, status: 'available', photo_url: '' };

export default function AdminBikes() {
  const [bikes, setBikes] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [message, setMessage] = useState('');

  async function load() {
    setBikes(await base44.entities.Bike.list('name'));
  }

  useEffect(() => {
    load();
  }, []);

  async function save() {
    if (form.id) {
      await base44.entities.Bike.update(form.id, form);
    } else {
      await base44.entities.Bike.create(form);
    }
    setForm(EMPTY);
    await load();
  }

  async function remove(bike) {
    await base44.entities.Bike.delete(bike.id);
    await load();
  }

  // A workshop report is private: it is uploaded as a private file and only its reference is stored.
  async function logService(bike, file) {
    const { file_uri } = await base44.integrations.Core.UploadPrivateFile({ file });
    await base44.entities.MaintenanceLog.create({
      bike_id: bike.id,
      performed_at: new Date().toISOString(),
      description: 'Service',
      cost: 0,
      report_uri: file_uri,
    });
    setMessage(`Service logged for ${bike.name}.`);
  }

  async function importSheet(fileUrl) {
    const { data } = await base44.functions.invoke('importBikes', { file_url: fileUrl, location_name: 'Harbour Street' });
    setMessage(`${data.created} bikes imported.`);
    await load();
  }

  return (
    <main>
      <h1>Bikes</h1>
      {message && <p role="status">{message}</p>}

      <section>
        <h2>{form.id ? 'Edit bike' : 'New bike'}</h2>
        <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Name" />
        <input value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} placeholder="Model" />
        <input type="number" value={form.daily_rate} onChange={(event) => setForm({ ...form, daily_rate: Number(event.target.value) })} />
        <PhotoUpload label="Photo" onUploaded={(url) => setForm({ ...form, photo_url: url })} />
        <Button onClick={save} disabled={!form.name}>Save</Button>
      </section>

      <section>
        <h2>Import from a spreadsheet</h2>
        <PhotoUpload label="Choose a file" accept=".csv,.xlsx" onUploaded={importSheet} />
      </section>

      <ul>
        {bikes.map((bike) => (
          <li key={bike.id}>
            {bike.name} ({bike.status})
            <Button onClick={() => setForm(bike)}>Edit</Button>
            <Button onClick={() => remove(bike)}>Delete</Button>
            <input type="file" aria-label={`Service report for ${bike.name}`} onChange={(event) => logService(bike, event.target.files[0])} />
          </li>
        ))}
      </ul>
    </main>
  );
}
