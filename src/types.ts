export interface Profile {
    uid: string;
    name: string;
    email: string;
    phone: string;
    dept: string;
    title: string;
    role: string;
    avatar_url?: string;
}

export const isAdmin = (user: Profile) => user.role === 'admin';

/** Which approval level someone reviews. Undefined for people who only file requests. */
export const reviewLevelOf = (user: Profile): number | undefined =>
    isAdmin(user) ? 100 : { HOD: 2, Principal: 3, Registrar: 4 }[user.title];

export interface LeaveLetter {
    place: string;
    date: string;
    to: string[];
    subject: string;
    paragraphs: string[];
    name: string;
    designation: string;
}

export interface LeaveApplication {
    id: number;
    created_at: string;
    faculty_id: string;
    leave_type: string;
    status: string;
    from_date?: string | null;
    to_date?: string | null;
    rejection_reason?: string | null;
    current_level: number;
    faculty?: Profile;
    voice_blob_name?: string;
    /** Missing when only the voice was sent */
    letter?: LeaveLetter | null;
}
export interface LeaveApproval {
    id: number;
    decision_by: string;
    decision: string;
    decision_at: string;
    leave_type: string;
    role: number;
    leave_applications?: LeaveApplication;
}

/** "4 Jan – 6 Jan · 3 days". Null for requests from before dates were recorded. */
export function leaveDates({ from_date, to_date }: LeaveApplication): string | null {
    if (!from_date || !to_date) return null;
    const show = (day: string) =>
        new Date(`${day}T00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const days = Math.round((Date.parse(to_date) - Date.parse(from_date)) / 86_400_000) + 1;
    return days === 1 ? `${show(from_date)} · 1 day` : `${show(from_date)} – ${show(to_date)} · ${days} days`;
}
