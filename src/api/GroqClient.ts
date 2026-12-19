import { supabase } from "./supabase";

export interface GroqMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface GroqProxyOptions {
  temperature?: number;
  responseFormat?: "json_object" | "text";
  maxTokens?: number;
}

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Invoca la Edge Function autenticada `groq-proxy` en Supabase.
 * La clave `GROQ_API_KEY` reside únicamente en los secrets del servidor.
 */
export const fetchGroqText = async (
  messages: GroqMessage[],
  options: GroqProxyOptions = {},
): Promise<string> => {
  if (!hasApiKey()) {
    throw new Error("Supabase configuration missing for AI proxy");
  }

  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();

  if (sessionError || !session?.access_token) {
    throw new Error("Active user session required to use AI features");
  }

  const { data, error } = await supabase.functions.invoke<{
    content?: string;
    error?: string;
  }>("groq-proxy", {
    headers: {
      Authorization: `Bearer ${session.access_token}`,
    },
    body: {
      messages,
      temperature: options.temperature ?? 0.7,
      responseFormat: options.responseFormat ?? "text",
      maxTokens: options.maxTokens,
    },
  });

  if (error) {
    throw new Error(error.message || "Error invoking groq-proxy Edge Function");
  }

  if (data?.error) {
    throw new Error(data.error);
  }

  const content = data?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("No content in AI response");
  }

  return content;
};

/**
 * Solicita una respuesta estructurada en JSON a través del proxy server-side `groq-proxy`.
 */
export const fetchGroq = async (
  messages: GroqMessage[],
  temperature: number = 0.7,
) => {
  const content = await fetchGroqText(messages, {
    temperature,
    responseFormat: "json_object",
  });

  return JSON.parse(content);
};

/**
 * Verifica si el cliente de Supabase está configurado para invocar el proxy de IA.
 */
export const hasApiKey = () => Boolean(supabaseUrl && supabaseAnonKey);
