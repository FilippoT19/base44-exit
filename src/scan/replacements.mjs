const DOC = 'docs/replacement-map.md';

/**
 * What takes the place of each Base44 service on a stack you run yourself (Supabase for the database,
 * sign-in and files; Vercel or another host for the site; GitHub for the code). One row per service,
 * in the order the reports show them. `doc` points at the part of the playbook that explains the move.
 *
 * @type {Record<string, {label: string, replacement: string, doc: string}>}
 */
export const REPLACEMENTS = {
  database: {
    label: 'Database (entities)',
    replacement: 'Postgres tables on Supabase, with row-level security in place of the access rules',
    doc: `${DOC}#database`,
  },
  auth: {
    label: 'Sign-in and users',
    replacement: 'Supabase Auth: one account per user with the same email; passwords cannot be exported, so people set a new one',
    doc: `${DOC}#auth`,
  },
  functions: {
    label: 'Backend functions',
    replacement: 'Supabase Edge Functions (also Deno) or routes on your host; the calls to the Base44 SDK are rewritten',
    doc: `${DOC}#functions`,
  },
  automations: {
    label: 'Automations',
    replacement: 'Scheduled jobs in the database (pg_cron), database triggers, or cron on your host',
    doc: `${DOC}#automations`,
  },
  uploads: {
    label: 'File uploads',
    replacement: 'Supabase Storage buckets, with a private bucket for private files',
    doc: `${DOC}#uploads`,
  },
  email: {
    label: 'Email (SendEmail)',
    replacement: 'An email API of your choice, called from a function with your own key',
    doc: `${DOC}#email`,
  },
  llm: {
    label: 'AI calls (InvokeLLM)',
    replacement: 'A model API called directly from a function with your own key',
    doc: `${DOC}#llm`,
  },
  image: {
    label: 'Image generation (GenerateImage)',
    replacement: 'An image model API called from a function with your own key',
    doc: `${DOC}#image`,
  },
  sms: {
    label: 'Text messages (SendSMS)',
    replacement: 'An SMS service called from a function with your own key',
    doc: `${DOC}#sms`,
  },
  extract: {
    label: 'Reading uploaded files (ExtractDataFromUploadedFile)',
    replacement: 'A parsing library for spreadsheets and CSV, or a model API for documents',
    doc: `${DOC}#extract`,
  },
  live: {
    label: 'Live updates (subscribe)',
    replacement: 'Supabase Realtime on the same tables',
    doc: `${DOC}#live`,
  },
  agents: {
    label: 'Agents',
    replacement: 'Your own agent code on a model API; the agent definitions are not carried over',
    doc: `${DOC}#agents`,
  },
  connectors: {
    label: 'Connectors and other integrations',
    replacement: "Each service's own API or OAuth app, with the keys kept in your function secrets",
    doc: `${DOC}#connectors`,
  },
  hosting: {
    label: 'Hosting and the app address',
    replacement: 'Vercel or another host deploying from your GitHub repository, on your own domain',
    doc: `${DOC}#hosting`,
  },
};

/** Built-in integration calls and the service row each belongs to. Anything else counts as a connector. */
export const INTEGRATION_SERVICE = {
  UploadFile: 'uploads',
  UploadPrivateFile: 'uploads',
  CreateFileSignedUrl: 'uploads',
  SendEmail: 'email',
  InvokeLLM: 'llm',
  GenerateImage: 'image',
  SendSMS: 'sms',
  ExtractDataFromUploadedFile: 'extract',
};

/** Integration calls that store or serve files only the signed-in user may read. */
export const PRIVATE_FILE_CALLS = ['UploadPrivateFile', 'CreateFileSignedUrl'];
