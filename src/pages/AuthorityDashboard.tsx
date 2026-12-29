import React, { useState, useEffect, useRef } from 'react';
import { Typography, Avatar, Spin, Button, App, Tabs, Badge, Input, Modal } from 'antd';
import { 
    AudioOutlined, 
    LogoutOutlined,
    PlayCircleFilled,
    PauseCircleFilled,
    CheckCircleFilled,
    CloseCircleFilled,
    HistoryOutlined,
    ClockCircleOutlined,
    EyeOutlined,
    UserOutlined
} from '@ant-design/icons';
import { motion, AnimatePresence } from 'framer-motion';
import { supabase } from '../supabaseClient';
import { api, errorText } from '../api';
import { useNavigate, useOutletContext } from 'react-router-dom';
import Letter from '../components/Letter';
import { leaveDates, reviewLevelOf } from '../types';
import type { Profile, LeaveApplication, LeaveApproval, LeaveLetter } from '../types';

const { Title, Text } = Typography;

const PREVIEW = 'preview';

/** Seconds. The speech service refuses more than 30, so recordings stop just before. */
const RECORDING_LIMIT = 29;

/** `embedded` hides the page header when the admin layout already provides one. */
const AuthorityDashboard: React.FC<{ embedded?: boolean }> = ({ embedded }) => {
    const { message, modal } = App.useApp();
    const user = useOutletContext<Profile>();
    const reviewLevel = reviewLevelOf(user);

    const [loading, setLoading] = useState(true);
    const [myApps, setMyApps] = useState<LeaveApplication[]>([]);
    const [pendingReviews, setPendingReviews] = useState<LeaveApplication[]>([]);
    const [decisionHistory, setDecisionHistory] = useState<LeaveApproval[]>([]);
    const [decidingId, setDecidingId] = useState<number | null>(null);
    const [isRecording, setIsRecording] = useState(false);
    const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
    const [recordedSeconds, setRecordedSeconds] = useState(0);
    const [secondsLeft, setSecondsLeft] = useState(RECORDING_LIMIT);
    // Belongs to exactly this recording, type and dates. Changing any of them drops it.
    const [preview, setPreview] = useState<{ speech: string; letter: LeaveLetter } | null>(null);
    const [previewOpen, setPreviewOpen] = useState(false);
    const [previewError, setPreviewError] = useState('');
    const [writing, setWriting] = useState(false);
    const [reading, setReading] = useState<LeaveLetter | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [rejecting, setRejecting] = useState<LeaveApplication | null>(null);
    const [reason, setReason] = useState('');
    const [leaveType, setLeaveType] = useState('Casual');
    const [currentlyPlaying, setCurrentlyPlaying] = useState<string | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const seenRef = useRef<Map<string, string> | null>(null);
    const navigate = useNavigate();

    const isPlayingPreview = currentlyPlaying === PREVIEW;

    useEffect(() => {
        fetchData();
        // Someone applied or decided: reload, and announceChanges() says what is new
        const channel = supabase
            .channel('leave_applications_web')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'leave_applications' }, fetchData)
            .subscribe();
        return () => {
            supabase.removeChannel(channel);
            audioRef.current?.pause();
            if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
            message.destroy('recording');
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const announceChanges = (mine: LeaveApplication[], toReview: LeaveApplication[]) => {
        const before = seenRef.current;
        seenRef.current = new Map([
            ...mine.map(app => [`mine-${app.id}`, app.status] as const),
            ...toReview.map(app => [`review-${app.id}`, app.status] as const),
        ]);
        if (!before) return; // first load, nothing is news

        for (const app of toReview) {
            if (!before.has(`review-${app.id}`)) message.info(`New leave request from ${app.faculty?.name || 'a colleague'}`);
        }
        for (const app of mine) {
            if (before.get(`mine-${app.id}`) === 'pending' && app.status !== 'pending') {
                message.info(`Your ${app.leave_type} leave was ${app.status}`);
            }
        }
    };

    const fetchData = async () => {
        try {
            let toReview: LeaveApplication[] = [];

            // 1. My Leaves
            const { data: apps, error: appsError } = await supabase
                .from('leave_applications')
                .select('*')
                .eq('faculty_id', user.uid)
                .order('created_at', { ascending: false });
            if (appsError) throw appsError;
            setMyApps(apps);

            if (reviewLevel) {
                // 2. Review Pending. !inner matters: without it the department filter only
                // blanks out the applicant and other departments' requests still come through.
                let query = supabase
                    .from('leave_applications')
                    .select('*, faculty:users!faculty_id!inner(*)')
                    .eq('current_level', reviewLevel)
                    .eq('status', 'pending')
                    .order('created_at', { ascending: true });

                if (user.title === 'HOD') {
                    query = query.eq('faculty.dept', user.dept);
                }

                const { data: pending, error: pendingError } = await query;
                if (pendingError) throw pendingError;
                setPendingReviews(pending);
                toReview = pending;

                // 3. Decision History
                const { data: history, error: historyError } = await supabase
                    .from('leave_approvals')
                    .select('*, leave_applications!application_id(*, faculty:users!faculty_id(*))')
                    .eq('decision_by', user.uid)
                    .order('decision_at', { ascending: false });
                if (historyError) throw historyError;
                setDecisionHistory(history);
            }
            announceChanges(apps, toReview);
        } catch (error) {
            console.error('Error fetching data:', error);
            message.error('Failed to load dashboard data');
        } finally {
            setLoading(false);
        }
    };

    const handleDecision = async (app: LeaveApplication, approve: boolean) => {
        setDecidingId(app.id);
        try {
            await api(`/user/leaves/${app.id}/decision`, 'POST', { approve, reason: approve ? undefined : reason });
            message.success(`Application ${approve ? 'approved' : 'rejected'} successfully`);
            setRejecting(null);
        } catch (error) {
            console.error('Error processing decision:', error);
            message.error(errorText(error, 'Action failed'));
        } finally {
            await fetchData();
            setDecidingId(null);
        }
    };

    const confirmApprove = (app: LeaveApplication) => modal.confirm({
        title: `Approve ${app.faculty?.name || 'this person'}'s leave?`,
        content: `${app.leave_type || 'Casual'} leave, ${leaveDates(app) || 'dates not given'}. You cannot undo this.`,
        okText: 'Approve',
        centered: true,
        onOk: () => handleDecision(app, true),
    });

    const handleLogout = async () => {
        await supabase.auth.signOut();
        navigate('/login');
    };
    
    const handleToggleRecording = async () => {
        if (isRecording) {
            recorderRef.current?.stop();
            return;
        }

        try {
            stopAudio();
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const recorder = new MediaRecorder(stream);
            const chunks: Blob[] = [];
            const startedAt = Date.now();

            const countdown = setInterval(() => {
                const left = RECORDING_LIMIT - (Date.now() - startedAt) / 1000;
                setSecondsLeft(Math.max(0, Math.ceil(left)));
                if (left <= 0 && recorder.state === 'recording') recorder.stop();
            }, 200);

            recorder.ondataavailable = (e) => chunks.push(e.data);
            recorder.onstop = () => {
                clearInterval(countdown);
                setIsRecording(false);
                message.destroy('recording');
                // Safari records mp4, everyone else webm
                setRecordedBlob(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
                setRecordedSeconds((Date.now() - startedAt) / 1000);
                stream.getTracks().forEach(track => track.stop());
            };

            recorder.start();
            recorderRef.current = recorder;
            setIsRecording(true);
            setSecondsLeft(RECORDING_LIMIT);
            setRecordedBlob(null);
            dropPreview();
            message.loading({ content: 'Listening...', key: 'recording', duration: 0 });
        } catch (err) {
            console.error('Microphone error:', err);
            message.error('Could not access the microphone. Allow it in your browser settings and try again.');
        }
    };

    const dropPreview = () => {
        setPreview(null);
        setPreviewOpen(false);
        setPreviewError('');
    };

    const handleDiscard = () => {
        stopAudio();
        setRecordedBlob(null);
        dropPreview();
    };

    const requestForm = (recording: Blob) => {
        const formData = new FormData();
        formData.append('audio', recording, 'recording');
        formData.append('leave_type', leaveType);
        formData.append('from_date', fromDate);
        formData.append('to_date', toDate);
        return formData;
    };

    const handlePreviewLetter = async () => {
        if (!recordedBlob) return;
        stopAudio();
        if (preview) return setPreviewOpen(true);
        setWriting(true);
        setPreviewError('');
        try {
            setPreview(await api('/user/leaves/preview', 'POST', requestForm(recordedBlob)));
            setPreviewOpen(true);
        } catch (err) {
            console.error('Letter error:', err);
            setPreviewError(errorText(err, 'The letter could not be written right now.'));
        } finally {
            setWriting(false);
        }
    };

    /** Without `speech` only the voice is sent. */
    const handleConfirmSubmit = async (speech?: string) => {
        if (!recordedBlob) return;
        stopAudio();
        setSubmitting(true);
        try {
            const formData = requestForm(recordedBlob);
            if (speech) formData.append('speech', speech);
            await api('/user/leaves', 'POST', formData);

            message.success(`${leaveType} Leave application submitted!`);
            setRecordedBlob(null); // only once it is safely sent
            dropPreview();
            setFromDate('');
            setToDate('');
            fetchData();
        } catch (err) {
            console.error('Upload error details:', err);
            message.error(errorText(err, 'Failed to submit leave request.'));
        } finally {
            setSubmitting(false);
        }
    };

    const stopAudio = () => {
        const audio = audioRef.current;
        audioRef.current = null;
        audio?.pause();
        if (audio?.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
        setCurrentlyPlaying(null);
    };

    // One player for everything, so two recordings can never talk over each other
    const startAudio = async (key: string, url: string) => {
        stopAudio();
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => audioRef.current === audio && stopAudio();
        setCurrentlyPlaying(key);
        try {
            await audio.play();
        } catch (err) {
            if (audioRef.current !== audio) return; // stopped by the user while loading
            stopAudio();
            throw err;
        }
    };

    const handlePlayAudio = async (blobName: string | undefined) => {
        if (!blobName) {
            message.warning('No audio file found for this request');
            return;
        }
        if (currentlyPlaying === blobName) return stopAudio();

        const hide = message.loading('Fetching audio...', 0);
        try {
            const { sasUrl } = await api<{ sasUrl: string }>('/user/get-sas-url', 'POST', { blobName });
            await startAudio(blobName, sasUrl);
        } catch (err) {
            console.error('Playback error:', err);
            message.error(errorText(err, 'Could not play audio.'));
        } finally {
            hide();
        }
    };

    const handlePlayPreview = async () => {
        if (!recordedBlob) return;
        if (isPlayingPreview) return stopAudio();
        try {
            await startAudio(PREVIEW, URL.createObjectURL(recordedBlob));
        } catch (err) {
            console.error('Preview error:', err);
            message.error('Could not play the recording.');
        }
    };

    const getStatusTag = (status: string) => {
        const s = status.toLowerCase();
        if (s === 'approved' || s === 'granted') return (
            <div className="flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-100/50">
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></div>
                <span className="text-emerald-700 font-bold text-xs">Approved</span>
            </div>
        );
        if (s === 'rejected') return (
            <div className="flex items-center space-x-1.5 px-3 py-1 rounded-full bg-rose-50 border border-rose-100/50">
                <div className="w-1.5 h-1.5 rounded-full bg-rose-500"></div>
                <span className="text-rose-700 font-bold text-xs">Rejected</span>
            </div>
        );
        return (
            <div className="flex items-center space-x-1.5 px-3 py-1 rounded-full bg-amber-50 border border-amber-100/50">
                <div className="w-1.5 h-1.5 rounded-full bg-amber-500"></div>
                <span className="text-amber-700 font-bold text-xs">Pending</span>
            </div>
        );
    };

    // Read the request instead of listening to it
    const eyeButton = (letter: LeaveLetter | null | undefined, label: string) => letter && (
        <Button
            shape="circle"
            aria-label={label}
            onClick={(e) => { e.stopPropagation(); setReading(letter); }}
            icon={<EyeOutlined className="text-xl" />}
            className="!h-12 !w-12 !bg-brand-light !text-brand !border-none shrink-0"
        />
    );

    if (loading) return <div className="min-h-screen flex items-center justify-center bg-[#F8F9FE]"><Spin size="large" /></div>;

    const recorder = (
        <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: "easeOut" }}
        >
            <div className="bg-white/60 backdrop-blur-2xl rounded-[3rem] shadow-2xl shadow-blue-900/5 border border-white p-1 relative overflow-clip group/card">
                <div className="absolute -top-24 -right-24 w-64 h-64 bg-blue-400/5 rounded-full blur-3xl group-hover/card:bg-blue-400/10 transition-colors duration-1000"></div>
                <div className="absolute -bottom-24 -left-24 w-64 h-64 bg-emerald-400/5 rounded-full blur-3xl group-hover/card:bg-emerald-400/10 transition-colors duration-1000"></div>
                
                <div className="flex flex-col items-center py-16 space-y-10 relative z-10">
                    <div className="text-center space-y-2 px-8">
                        <Title level={2} className="!m-0 !text-slate-900 !font-black !tracking-tighter">
                            {isRecording ? 'Listening...' : recordedBlob ? 'Final Step' : 'Request Leave'}
                        </Title>
                        <Text className="text-slate-500 font-semibold text-base block tracking-tight">
                            {isRecording 
                                ? 'Capturing your voice message' 
                                : recordedBlob 
                                    ? 'Choose the type and dates, then read your letter' 
                                    : 'Speak in Telugu or English. It becomes a letter that you read before sending.'}
                        </Text>
                    </div>
                    
                    <div className="relative">
                        {!recordedBlob ? (
                            <>
                                <AnimatePresence>
                                    {isRecording && (
                                        <>
                                            <motion.div 
                                                initial={{ scale: 0.8, opacity: 0 }}
                                                animate={{ scale: 1.5, opacity: 0.15 }}
                                                exit={{ scale: 0.8, opacity: 0 }}
                                                transition={{ repeat: Infinity, duration: 1.5 }}
                                                className="absolute inset-0 bg-rose-500 rounded-full blur-2xl"
                                            />
                                        </>
                                    )}
                                </AnimatePresence>
                                
                                <motion.div
                                    whileHover={{ scale: 1.05 }}
                                    whileTap={{ scale: 0.95 }}
                                    className="relative z-20"
                                >
                                    <Button 
                                        type="primary" 
                                        shape="circle" 
                                        icon={isRecording ? <div className="w-6 h-6 bg-white rounded-md animate-pulse" /> : <AudioOutlined className="text-5xl" />}
                                        aria-label={isRecording ? 'Stop recording' : 'Start recording'}
                                        onClick={handleToggleRecording}
                                        className={`h-40 w-40 border-4 border-white shadow-2xl flex items-center justify-center transition-all duration-700 ${
                                            isRecording 
                                            ? 'bg-gradient-to-br from-rose-500 to-rose-600 shadow-rose-500/40' 
                                            : 'bg-gradient-to-br from-blue-500 to-blue-600 shadow-blue-500/40'
                                        }`}
                                    />
                                </motion.div>
                            </>
                        ) : (
                            <motion.div 
                                initial={{ opacity: 0, scale: 0.9 }}
                                animate={{ opacity: 1, scale: 1 }}
                                className="flex flex-col items-center gap-8 w-full px-5 sm:px-12"
                            >
                                <div className="flex flex-wrap justify-center gap-3">
                                    {['Casual', 'Medical', 'Vacation'].map((type) => (
                                        <button
                                            key={type}
                                            disabled={writing}
                                            onClick={() => { setLeaveType(type); dropPreview(); }}
                                            className={`px-6 py-3 rounded-2xl font-bold text-sm transition-all duration-500 border-2 ${
                                                leaveType === type 
                                                ? 'bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-200' 
                                                : 'bg-white/80 border-slate-100 text-slate-500 hover:border-blue-200 hover:text-blue-500'
                                            }`}
                                        >
                                            {type}
                                        </button>
                                    ))}
                                </div>

                                <div className="flex flex-wrap justify-center gap-4">
                                    <label className="text-sm font-semibold text-slate-600">
                                        From
                                        <Input
                                            type="date"
                                            value={fromDate}
                                            disabled={writing}
                                            onChange={(e) => {
                                                dropPreview();
                                                setFromDate(e.target.value);
                                                if (!toDate || toDate < e.target.value) setToDate(e.target.value);
                                            }}
                                            className="!mt-1 !h-12 !rounded-2xl"
                                        />
                                    </label>
                                    <label className="text-sm font-semibold text-slate-600">
                                        To
                                        <Input
                                            type="date"
                                            value={toDate}
                                            min={fromDate}
                                            disabled={writing}
                                            onChange={(e) => { setToDate(e.target.value); dropPreview(); }}
                                            className="!mt-1 !h-12 !rounded-2xl"
                                        />
                                    </label>
                                </div>

                                {/* Audio Preview Controls */}
                                <div className="w-full max-w-sm bg-slate-50/80 rounded-3xl p-4 flex items-center gap-4 border border-white">
                                    <Button
                                        shape="circle"
                                        icon={isPlayingPreview ? <div className="flex gap-1 items-center justify-center"><div className="w-1.5 h-4 bg-blue-600 rounded-full animate-pulse" /><div className="w-1.5 h-6 bg-blue-600 rounded-full animate-pulse" /><div className="w-1.5 h-4 bg-blue-600 rounded-full animate-pulse" /></div> : <PlayCircleFilled className="text-2xl" />}
                                        aria-label={isPlayingPreview ? 'Stop preview' : 'Play preview'}
                                        onClick={handlePlayPreview}
                                        className="!h-14 !w-14 !bg-white !border-none shadow-sm text-blue-600 flex items-center justify-center"
                                    />
                                    <div className="flex-grow">
                                        <div className="flex items-center justify-between mb-1 whitespace-nowrap">
                                            <Text className="text-xs font-bold text-slate-500">Recorded Audio</Text>
                                            <Text className="text-xs font-bold text-blue-600">{isPlayingPreview ? 'Playing...' : 'Ready'}</Text>
                                        </div>
                                        <div className="h-1.5 bg-white rounded-full overflow-hidden">
                                            <motion.div 
                                                initial={{ width: 0 }}
                                                animate={{ width: isPlayingPreview ? '100%' : '0%' }}
                                                transition={{ duration: isPlayingPreview ? recordedSeconds : 0, ease: "linear" }}
                                                className="h-full bg-blue-500"
                                            />
                                        </div>
                                    </div>
                                </div>

                                <div className="flex gap-4 w-full max-w-xs">
                                    <Button 
                                        className="h-14 flex-1 !rounded-2xl !font-bold !text-slate-500 !border-slate-100 hover:!bg-slate-50"
                                        disabled={submitting || writing}
                                        onClick={handleDiscard}
                                    >
                                        Discard
                                    </Button>
                                    <Button 
                                        type="primary"
                                        className="h-14 flex-[2] !rounded-2xl !font-bold enabled:!bg-blue-600 !border-none enabled:shadow-xl shadow-blue-500/20 active:scale-95 transition-all"
                                        loading={writing}
                                        disabled={!fromDate || toDate < fromDate || submitting}
                                        onClick={handlePreviewLetter}
                                    >
                                        Preview letter
                                    </Button>
                                </div>

                                {previewError && (
                                    <div role="alert" className="w-full max-w-xs text-center space-y-3">
                                        <Text className="block !text-rose-700">{previewError}</Text>
                                        <Button loading={submitting} onClick={() => handleConfirmSubmit()}>Send voice only</Button>
                                    </div>
                                )}
                            </motion.div>
                        )}
                    </div>

                    {!recordedBlob && (
                        <div className="flex flex-col items-center gap-2">
                            <span className={`font-black text-xs transition-all duration-500 ${isRecording ? 'text-rose-500 scale-110' : 'text-slate-500'}`}>
                                {isRecording ? `${secondsLeft}s left. Tap to stop` : 'Tap to record'}
                            </span>
                        </div>
                    )}
                </div>
            </div>
        </motion.div>
    );

    const items = [
        ...(reviewLevel ? [
            {
                key: '2',
                label: (
                    <span className="flex items-center space-x-2 px-1 sm:px-2">
                        <ClockCircleOutlined />
                        <span className="font-bold">To review</span>
                        {pendingReviews.length > 0 && (
                            <Badge 
                                count={pendingReviews.length} 
                                className="ml-1" 
                                styles={{
                                    indicator: {
                                        backgroundColor: '#3b82f6',
                                        boxShadow: '0 0 0 2px #fff',
                                        fontSize: '10px',
                                        fontWeight: '800'
                                    }
                                }}
                            />
                        )}
                    </span>
                ),
                children: (
                <div className="grid grid-cols-1 gap-6 pt-2">
                   <AnimatePresence mode="popLayout">
                    {pendingReviews.length === 0 ? (
                        <div className="py-20 text-center flex flex-col items-center">
                            <div className="w-16 h-16 bg-emerald-50 rounded-2xl flex items-center justify-center mb-4">
                                <CheckCircleFilled className="text-2xl text-emerald-300" />
                            </div>
                            <Text className="text-slate-500 font-medium tracking-tight">All caught up. No requests are waiting for you.</Text>
                        </div>
                    ) : (
                        pendingReviews.map((app, index) => (
                            <motion.div
                                key={app.id}
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: index * 0.1 }}
                            >
                                <div className="bg-white rounded-[2rem] p-4 sm:p-6 shadow-sm border border-slate-100 hover:shadow-xl transition-all duration-500 overflow-hidden group">
                                    <div className="flex flex-col space-y-6">
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center space-x-4">
                                                <div className="relative">
                                                    <Avatar size={56} className="bg-brand text-white font-bold text-lg border-2 border-white shadow-sm">
                                                        {(app.faculty?.name || 'U')[0]}
                                                    </Avatar>
                                                </div>
                                                <div>
                                                    <Text className="block font-bold text-slate-800 text-lg leading-none">{app.faculty?.name || 'Unknown'}</Text>
                                                    <div className="flex flex-wrap items-center mt-1.5 gap-x-2 gap-y-1">
                                                        <span className="text-xs text-brand font-bold bg-brand-light px-2 py-0.5 rounded-md">{app.faculty?.title}</span>
                                                        <span className="text-xs text-slate-500 font-bold">{app.faculty?.dept}</span>
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-2 shrink-0">
                                            {eyeButton(app.letter, `Read letter from ${app.faculty?.name}`)}
                                            <Button 
                                                shape="circle"
                                                aria-label={`Play request from ${app.faculty?.name}`}
                                                onClick={() => handlePlayAudio(app.voice_blob_name)}
                                                icon={currentlyPlaying && currentlyPlaying === app.voice_blob_name ? <PauseCircleFilled className="text-2xl" /> : <PlayCircleFilled className="text-2xl" />}
                                                className="h-12 w-12 bg-brand-light text-brand border-none hover:scale-105 transition-all flex items-center justify-center p-0"
                                            />
                                            </div>
                                        </div>
                                        
                                        <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 flex flex-wrap items-center justify-between gap-3">
                                            <div>
                                                <Text className="block font-bold text-slate-500 text-xs mb-0.5">Leave Type</Text>
                                                <Text className="text-slate-800 font-bold text-sm">{app.leave_type || 'Casual'} Leave</Text>
                                            </div>
                                            <div>
                                                <Text className="block font-bold text-slate-500 text-xs mb-0.5">Dates</Text>
                                                <Text className="text-slate-800 font-bold text-sm">{leaveDates(app) || 'Not given'}</Text>
                                            </div>
                                            <div className="sm:text-right">
                                                <Text className="block font-bold text-slate-500 text-xs mb-0.5">Submitted</Text>
                                                <Text className="text-slate-500 text-xs font-medium">
                                                    {new Date(app.created_at).toLocaleDateString()}
                                                </Text>
                                            </div>
                                        </div>

                                        <div className="flex gap-3">
                                            <Button 
                                                danger 
                                                icon={<CloseCircleFilled />} 
                                                disabled={decidingId !== null}
                                                onClick={() => { setReason(''); setRejecting(app); }}
                                                className="h-12 flex-1 rounded-xl font-bold !text-sm border-none bg-rose-50 text-rose-500 hover:bg-rose-100"
                                            >
                                                Reject
                                            </Button>
                                            <Button 
                                                type="primary" 
                                                icon={<CheckCircleFilled />} 
                                                loading={decidingId === app.id}
                                                disabled={decidingId !== null}
                                                onClick={() => confirmApprove(app)}
                                                className="h-12 flex-2 rounded-xl bg-brand border-none font-bold !text-sm shadow-lg shadow-brand/20"
                                            >
                                                Approve
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        ))
                    )}
                   </AnimatePresence>
                </div>
            )
            }
        ] : []),
        {
            key: '1',
            label: (
                <span className="flex items-center space-x-2 px-1 sm:px-2">
                    <UserOutlined />
                    <span className="font-bold">My leave</span>
                </span>
            ),
            children: (
                <div className="grid grid-cols-1 gap-4 pt-2">
                    {!!reviewLevel && <div className="mb-8">{recorder}</div>}
                    <AnimatePresence mode="popLayout">
                        {myApps.length === 0 ? (
                            <div className="py-20 text-center flex flex-col items-center">
                                <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center mb-4">
                                    <HistoryOutlined className="text-2xl text-slate-300" />
                                </div>
                                <Text className="text-slate-500 font-medium tracking-tight">No leave requests found yet.</Text>
                            </div>
                        ) : (
                            myApps.map((app, index) => (
                                <motion.div
                                    key={app.id}
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ delay: index * 0.05 }}
                                    whileHover={{ y: -2 }}
                                    onClick={() => handlePlayAudio(app.voice_blob_name)}
                                    className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 flex items-center justify-between hover:shadow-md hover:border-brand/20 transition-all cursor-pointer group"
                                >
                                    <div className="flex items-center space-x-4">
                                        <div className={`h-12 w-12 shrink-0 rounded-xl flex items-center justify-center transition-all duration-300 ${currentlyPlaying && currentlyPlaying === app.voice_blob_name ? 'bg-brand scale-110 shadow-lg shadow-brand/20' : 'bg-slate-50 group-hover:bg-brand-light'}`}>
                                            <AudioOutlined className={`text-xl transition-colors duration-300 ${currentlyPlaying && currentlyPlaying === app.voice_blob_name ? 'text-white' : 'text-brand group-hover:text-brand'}`} />
                                        </div>
                                        <div>
                                            <Text className="block font-bold text-slate-800 text-base tracking-tight capitalize">{app.leave_type} Leave</Text>
                                            <div className="flex items-center mt-1 space-x-3">
                                                <Text className="text-xs text-slate-500 font-medium">
                                                    {new Date(app.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                                                </Text>
                                                {getStatusTag(app.status)}
                                            </div>
                                            {leaveDates(app) && <Text className="block mt-1 text-sm text-slate-600">{leaveDates(app)}</Text>}
                                            {app.rejection_reason && <Text className="block mt-1 text-sm !text-rose-700">Reason: {app.rejection_reason}</Text>}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        {eyeButton(app.letter, 'Read letter')}
                                        {currentlyPlaying && currentlyPlaying === app.voice_blob_name ? (
                                            <div className="flex gap-1 items-center px-4">
                                                <div className="w-1 h-4 bg-brand rounded-full animate-[bounce_1s_infinite_0ms]" />
                                                <div className="w-1 h-6 bg-brand rounded-full animate-[bounce_1s_infinite_200ms]" />
                                                <div className="w-1 h-4 bg-brand rounded-full animate-[bounce_1s_infinite_400ms]" />
                                            </div>
                                        ) : (
                                            <PlayCircleFilled className="text-4xl text-brand/40 group-hover:text-brand transition-all" />
                                        )}
                                    </div>
                                </motion.div>
                            ))
                        )}
                    </AnimatePresence>
                </div>
            )
        },
        ...(reviewLevel ? [
            {
                key: '3',
                label: (
                    <span className="flex items-center space-x-2 px-1 sm:px-2">
                        <HistoryOutlined />
                        <span className="font-bold">Decided</span>
                    </span>
                ),
                children: (
                <div className="grid grid-cols-1 gap-4 pt-2">
                    <AnimatePresence mode="popLayout">
                        {decisionHistory.length === 0 ? (
                            <div className="py-20 text-center flex flex-col items-center">
                                <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center mb-4">
                                    <HistoryOutlined className="text-2xl text-slate-300" />
                                </div>
                                <Text className="text-slate-500 font-medium tracking-tight">No decision history available.</Text>
                            </div>
                        ) : (
                            decisionHistory.map((item, index) => (
                                <motion.div
                                    key={item.id}
                                    initial={{ opacity: 0, x: -10 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    transition={{ delay: index * 0.05 }}
                                    className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 flex items-center justify-between group"
                                >
                                    <div className="flex items-center space-x-4">
                                        <div className={`h-12 w-12 shrink-0 rounded-xl flex items-center justify-center ${item.decision === 'Approved' || item.decision === 'granted' ? 'bg-emerald-50' : 'bg-rose-50'}`}>
                                            {item.decision === 'Approved' || item.decision === 'granted' ? 
                                                <CheckCircleFilled className="text-emerald-500 text-xl" /> : 
                                                <CloseCircleFilled className="text-rose-500 text-xl" />
                                            }
                                        </div>
                                        <div>
                                            <div className="flex items-center space-x-2">
                                                <Text className="block font-bold text-slate-800 text-base tracking-tight leading-none">
                                                    {item.leave_applications?.faculty?.name || 'Faculty Request'}
                                                </Text>
                                                <span className={`text-xs font-bold px-2 py-0.5 rounded-md ${item.decision === 'Approved' || item.decision === 'granted' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>
                                                    {item.decision === 'Approved' || item.decision === 'granted' ? 'Approved' : 'Rejected'}
                                                </span>
                                            </div>
                                            <Text className="text-xs text-slate-500 font-medium mt-1 block">
                                                {item.leave_applications?.leave_type || 'Casual'} Leave • {new Date(item.decision_at).toLocaleDateString()}
                                            </Text>
                                            {item.leave_applications && leaveDates(item.leave_applications) && <Text className="block text-sm text-slate-600">{leaveDates(item.leave_applications)}</Text>}
                                            {item.leave_applications?.rejection_reason && <Text className="block text-sm !text-rose-700">Reason: {item.leave_applications.rejection_reason}</Text>}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        {eyeButton(item.leave_applications?.letter, 'Read letter')}
                                        <Button 
                                            type="text"
                                            aria-label="Play recording"
                                            onClick={() => handlePlayAudio(item.leave_applications?.voice_blob_name)}
                                            icon={<PlayCircleFilled className="text-3xl text-brand/30 group-hover:text-brand transition-colors" />}
                                            className="flex items-center justify-center hover:bg-transparent"
                                        />
                                    </div>
                                </motion.div>
                            ))
                        )}
                    </AnimatePresence>
                </div>
            )
            }
        ] : [])
    ];

    return (
        <div className="min-h-screen bg-transparent pb-20 animate-in fade-in duration-1000">
            {/* 🔵 HEADER (Apple Style) */}
            {!embedded && <header className="sticky top-0 z-50 bg-white/90 backdrop-blur-[40px] border-b border-white/40 px-4 sm:px-8 py-4 flex items-center justify-between shadow-[0_4px_30px_rgba(0,0,0,0.02)]">
                <div className="flex items-center space-x-6">
                    <div className="relative group cursor-pointer">
                        <Avatar 
                            size={52} 
                            className="bg-gradient-to-br from-blue-50 to-blue-100 text-blue-600 font-bold text-xl border-2 border-white shadow-md transition-transform duration-500 group-hover:scale-110"
                            src={user.avatar_url}
                        >
                            {(user.name || '?')[0]}
                        </Avatar>
                        <div className="absolute -bottom-0.5 -right-0.5 w-4 h-4 bg-emerald-500 rounded-full border-2 border-white shadow-sm"></div>
                    </div>
                    <div>
                        <Title level={4} className="!m-0 !text-slate-900 !font-extrabold !leading-tight !tracking-tight">
                            {user.name || 'Faculty Member'}
                        </Title>
                        <div className="flex items-center gap-2 mt-0.5">
                            <span className="text-xs bg-blue-500 text-white font-black px-2 py-0.5 rounded-md leading-none">
                                {user.title || 'Faculty'}
                            </span>
                            <span className="text-xs text-slate-500 font-bold border-l border-slate-200 pl-2">
                                {user.dept}
                            </span>
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-4">
                    <Button 
                        type="text" 
                        aria-label="Sign out"
                        icon={<LogoutOutlined className="text-xl" />} 
                        onClick={handleLogout}
                        className="!w-12 !h-12 flex items-center justify-center !text-slate-500 hover:!bg-rose-50 hover:!text-rose-500 hover:!border-rose-100 border border-transparent rounded-2xl transition-all duration-300 group"
                    />
                </div>
            </header>}

            <div className={`max-w-3xl mx-auto pb-10 ${embedded ? 'sm:px-6 sm:mt-12' : 'px-4 sm:px-6 mt-6 sm:mt-12'}`}>
                {/* Reviewers find it under "My leave": they come here to review first */}
                {!reviewLevel && recorder}

                {/* 📋 LIST SECTION */}
                <div className={reviewLevel ? '' : 'mt-16'}>
                    <Tabs 
                        defaultActiveKey={reviewLevel ? '2' : '1'} 
                        items={items} 
                        className="apple-tabs"
                        centered
                    />
                </div>
            </div>

            <Modal title="Leave letter" open={reading !== null} onCancel={() => setReading(null)} footer={null} centered>
                {reading && <Letter letter={reading} />}
            </Modal>

            <Modal
                title="Your letter"
                open={previewOpen}
                onCancel={() => setPreviewOpen(false)}
                centered
                footer={
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button danger disabled={submitting} onClick={handleDiscard}>Delete</Button>
                        <Button disabled={submitting} onClick={() => { setPreviewOpen(false); handleToggleRecording(); }}>Record again</Button>
                        <Button type="primary" loading={submitting} onClick={() => handleConfirmSubmit(preview?.speech)}>Send letter</Button>
                    </div>
                }
            >
                {preview && <Letter letter={preview.letter} />}
            </Modal>

            <Modal
                title={`Reject the request from ${rejecting?.faculty?.name || 'this person'}?`}
                open={rejecting !== null}
                onCancel={() => setRejecting(null)}
                onOk={() => rejecting && handleDecision(rejecting, false)}
                okText="Reject request"
                okButtonProps={{ danger: true, disabled: !reason.trim(), loading: decidingId !== null }}
                centered
            >
                <label>
                    Reason ({rejecting?.faculty?.name || 'the applicant'} will see this)
                    <Input.TextArea
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        maxLength={500}
                        rows={3}
                        autoFocus
                        className="!mt-2"
                    />
                </label>
            </Modal>

            <style>{`
                .apple-tabs .ant-tabs-nav {
                    border-bottom: none !important;
                    margin-bottom: 40px !important;
                }
                
                .apple-tabs .ant-tabs-tab {
                    padding: 12px 24px !important;
                    margin: 0 8px !important;
                    border-radius: 20px !important;
                    background: rgba(255, 255, 255, 0.4) !important;
                    border: 1px border-white/40 !important;
                    transition: all 0.5s cubic-bezier(0.4, 0, 0.2, 1) !important;
                    backdrop-filter: blur(10px);
                }

                /* All three tabs have to fit a phone, or one hides behind "..." */
                @media (max-width: 640px) {
                    .apple-tabs .ant-tabs-nav { margin-bottom: 16px !important; }
                    .apple-tabs .ant-tabs-tab { padding: 10px 6px !important; margin: 0 2px !important; }
                    .apple-tabs .ant-tabs-tab .anticon { display: none; }
                }

                .apple-tabs .ant-tabs-tab:hover {
                    background: rgba(255, 255, 255, 0.8) !important;
                    color: #2563eb !important;
                    transform: translateY(-2px);
                    box-shadow: 0 10px 30px -10px rgba(0,0,0,0.05);
                }
                
                .apple-tabs .ant-tabs-tab-active {
                    background: white !important;
                    box-shadow: 0 15px 35px -10px rgba(59, 130, 246, 0.15) !important;
                }
                
                .apple-tabs .ant-tabs-tab-active .ant-tabs-tab-btn {
                    color: #2563eb !important;
                    font-weight: 800 !important;
                    letter-spacing: -0.02em;
                }
                
                .apple-tabs .ant-tabs-ink-bar {
                    display: none !important;
                }

                .ant-spin-dot-item {
                    background-color: #3b82f6 !important;
                }
            `}</style>
        </div>
    );
};

export default AuthorityDashboard;
