import { useState } from 'react';
import { fetchGroqText } from '../api/GroqClient';

/**
 * Hook de traducción usando la Supabase Edge Function `groq-proxy` (Llama 3).
 * Mantiene la clave de Groq exclusivamente en el servidor.
 */
export const useTranslation = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const translate = async (text: string, targetLanguage: 'Spanish' | 'English'): Promise<string | null> => {
    if (!text.trim()) return null;

    setLoading(true);
    setError(null);

    try {
      const content = await fetchGroqText(
        [
          {
            role: 'system',
            content:
              'Eres un traductor experto. Traduce el texto al idioma destino. Responde UNICAMENTE con el texto traducido, sin explicaciones, sin comillas y sin etiquetas.',
          },
          {
            role: 'user',
            content: `Traduce esto a ${targetLanguage}: ${text.trim()}`,
          },
        ],
        {
          temperature: 0.1,
          responseFormat: 'text',
        },
      );

      const translated = content.trim();
      setLoading(false);
      return translated;
    } catch (err: any) {
      console.error('Translation Error:', err);
      setError('IA no disponible. Escribe manualmente.');
      setLoading(false);
      return null;
    }
  };

  return { translate, loading, error };
};
