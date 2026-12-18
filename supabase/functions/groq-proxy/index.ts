import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "llama-3.1-8b-instant";
const ALLOWED_MODELS = new Set([
  "llama-3.1-8b-instant",
  "llama-3.3-70b-versatile",
]);

const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4000;
const MAX_TOTAL_CHARS = 12000;
const MAX_TOKENS_LIMIT = 1024;
const DEFAULT_MAX_TOKENS = 768;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface GroqProxyRequest {
  messages: ChatMessage[];
  temperature?: number;
  responseFormat?: "json_object" | "text";
  model?: string;
  maxTokens?: number;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function validateMessages(messages: unknown): {
  valid: boolean;
  error?: string;
  sanitized?: ChatMessage[];
} {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { valid: false, error: "messages must be a non-empty array" };
  }

  if (messages.length > MAX_MESSAGES) {
    return {
      valid: false,
      error: `messages exceeds maximum of ${MAX_MESSAGES} items`,
    };
  }

  const allowedRoles = new Set(["system", "user", "assistant"]);
  let totalChars = 0;
  const sanitized: ChatMessage[] = [];

  for (const item of messages) {
    if (!item || typeof item !== "object") {
      return { valid: false, error: "Each message must be an object" };
    }

    const { role, content } = item as { role?: unknown; content?: unknown };
    if (typeof role !== "string" || !allowedRoles.has(role)) {
      return {
        valid: false,
        error: "Invalid message role; expected system, user, or assistant",
      };
    }

    if (typeof content !== "string" || content.trim().length === 0) {
      return { valid: false, error: "Message content must be a non-empty string" };
    }

    if (content.length > MAX_MESSAGE_CHARS) {
      return {
        valid: false,
        error: `Message content exceeds maximum of ${MAX_MESSAGE_CHARS} characters`,
      };
    }

    totalChars += content.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      return {
        valid: false,
        error: `Total prompt size exceeds maximum of ${MAX_TOTAL_CHARS} characters`,
      };
    }

    sanitized.push({
      role: role as ChatMessage["role"],
      content,
    });
  }

  return { valid: true, sanitized };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing or invalid Authorization header" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error("Supabase environment variables missing in Edge Function");
    return jsonResponse({ error: "Server configuration error" }, 500);
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: { Authorization: authHeader },
    },
  });

  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(token);

  if (authError || !user) {
    return jsonResponse({ error: "Unauthorized: invalid or expired session" }, 401);
  }

  const groqApiKey = Deno.env.get("GROQ_API_KEY");
  if (!groqApiKey) {
    console.error("GROQ_API_KEY secret is not configured in Supabase");
    return jsonResponse({ error: "AI service not configured on server" }, 500);
  }

  let body: GroqProxyRequest;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload" }, 400);
  }

  const validation = validateMessages(body?.messages);
  if (!validation.valid || !validation.sanitized) {
    return jsonResponse({ error: validation.error ?? "Invalid messages" }, 400);
  }

  const rawTemperature = body.temperature ?? 0.7;
  if (
    typeof rawTemperature !== "number" ||
    Number.isNaN(rawTemperature) ||
    rawTemperature < 0 ||
    rawTemperature > 2
  ) {
    return jsonResponse({ error: "temperature must be a number between 0 and 2" }, 400);
  }

  const model = body.model ?? DEFAULT_MODEL;
  if (typeof model !== "string" || !ALLOWED_MODELS.has(model)) {
    return jsonResponse({ error: "Requested model is not allowed" }, 400);
  }

  const responseFormat = body.responseFormat ?? "json_object";
  if (responseFormat !== "json_object" && responseFormat !== "text") {
    return jsonResponse(
      { error: "responseFormat must be 'json_object' or 'text'" },
      400,
    );
  }

  const requestedMaxTokens = body.maxTokens ?? DEFAULT_MAX_TOKENS;
  const maxTokens =
    typeof requestedMaxTokens === "number" &&
    Number.isFinite(requestedMaxTokens) &&
    requestedMaxTokens > 0
      ? Math.min(Math.floor(requestedMaxTokens), MAX_TOKENS_LIMIT)
      : DEFAULT_MAX_TOKENS;

  const groqPayload: Record<string, unknown> = {
    model,
    messages: validation.sanitized,
    temperature: rawTemperature,
    max_tokens: maxTokens,
  };

  if (responseFormat === "json_object") {
    groqPayload.response_format = { type: "json_object" };
  }

  try {
    const groqResponse = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${groqApiKey}`,
      },
      body: JSON.stringify(groqPayload),
    });

    const groqData = await groqResponse.json();

    if (!groqResponse.ok) {
      console.error("Groq upstream error:", groqResponse.status, groqData);
      return jsonResponse(
        { error: "Upstream AI provider error" },
        groqResponse.status >= 500 ? 502 : groqResponse.status,
      );
    }

    const content = groqData?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.length === 0) {
      return jsonResponse({ error: "No content in AI response" }, 502);
    }

    return jsonResponse({ content }, 200);
  } catch (error) {
    console.error("groq-proxy unexpected error:", error);
    return jsonResponse({ error: "Failed to reach AI provider" }, 502);
  }
});
