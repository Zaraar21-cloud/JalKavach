// Vercel entry: the same desk as `npm run demo` (disposable in-memory data, rehearsal codes),
// with Gemini for reading reports and the voice line. Message channels are deliberately NOT
// started here: Telegram, SMS, phone calls and WhatsApp keep running on the laptop
// (`npm run share`), so a deployment can never take a bot or webhook away from it.
import { createLiveGateway, hedged } from "./src/ai/gateway.ts";
import { operations } from "./src/operations.ts";
import { supabaseShare } from "./src/shared.ts";

const key = process.env.GEMINI_API_KEY?.trim();
const ai = key ? createLiveGateway() : null;
const reader = ai && hedged(createLiveGateway(Number(process.env.MESSAGE_CALLS_PER_MIN) || 24), 4000);
const voice = key ? { key } : null;
// Phones open this site over https, so the QR codes point here and GPS and the microphone work.
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const app = operations({ file: ":memory:", showcase: { phoneOrigin: host ? "https://" + host : null }, ai, reader, voice,
  // The hosted demo has no laptop, so the rehearsal desk code opens the control room from anywhere.
  remoteAdmin: true,
  // Vercel runs several copies; they share sign-ins and the scenario through Supabase.
  shared: process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? supabaseShare(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY.trim(), "jalkavach", process.env.JK_SHARE_PATH || "desk.json") : undefined });
app.set("trust proxy", true);

export default app;
