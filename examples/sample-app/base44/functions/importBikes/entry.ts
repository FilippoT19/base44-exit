import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';

// Helper for the admin page: reads an uploaded spreadsheet and creates one bike per row.
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (user?.role !== 'admin') {
      return Response.json({ error: 'Admins only.' }, { status: 403 });
    }

    const { file_url, location_name } = await req.json();
    const [location] = await base44.entities.Location.filter({ name: location_name });
    if (!location) {
      return Response.json({ error: `No shop is called ${location_name}.` }, { status: 400 });
    }

    const extracted = await base44.integrations.Core.ExtractDataFromUploadedFile({
      file_url,
      json_schema: {
        type: 'object',
        properties: {
          bikes: {
            type: 'array',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, model: { type: 'string' }, daily_rate: { type: 'number' } },
            },
          },
        },
      },
    });
    if (extracted.status !== 'success') {
      return Response.json({ error: 'The file could not be read.' }, { status: 422 });
    }

    const rows = extracted.output.bikes.map((bike) => ({ ...bike, status: 'available', location_id: location.id }));
    const created = await base44.entities.Bike.bulkCreate(rows);
    return Response.json({ created: created.length });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
