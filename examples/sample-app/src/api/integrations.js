import { base44 } from './base44Client';

// The older way to reach Base44's built-in services. Newer code calls base44.integrations.Core itself.
export const Core = base44.integrations.Core;

export const UploadFile = base44.integrations.Core.UploadFile;
export const UploadPrivateFile = base44.integrations.Core.UploadPrivateFile;
export const SendEmail = base44.integrations.Core.SendEmail;
export const InvokeLLM = base44.integrations.Core.InvokeLLM;
