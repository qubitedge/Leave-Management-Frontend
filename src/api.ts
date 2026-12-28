import { supabase } from './supabaseClient';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

export const errorText = (error: unknown, fallback: string) =>
    (error as { message?: string } | null)?.message || fallback;

/** Calls our backend as the signed-in user. Throws with the server's own message. */
export async function api<T = unknown>(path: string, method = 'GET', body?: FormData | object): Promise<T> {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Your session has ended. Please sign in again.');

    const isForm = body instanceof FormData;
    const response = await fetch(API_URL + path, {
        method,
        headers: {
            Authorization: `Bearer ${session.access_token}`,
            ...(body && !isForm && { 'Content-Type': 'application/json' }),
        },
        body: isForm ? body : body && JSON.stringify(body),
    }).catch(() => {
        throw new Error('Could not reach the server. Check your connection and try again.');
    });

    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || `Request failed (${response.status})`);
    return result as T;
}
