import React from 'react';
import type { LeaveLetter } from '../types';

/** A finished leave letter. The server writes it; this only shows it. */
const Letter: React.FC<{ letter: LeaveLetter }> = ({ letter }) => (
    <article className="border border-slate-200 bg-white p-5 sm:p-8 space-y-5 text-base leading-relaxed text-slate-900 break-words">
        <p className="text-right">{letter.place}<br />{letter.date}</p>
        <p>To{letter.to.map((line) => <React.Fragment key={line}><br />{line}</React.Fragment>)}</p>
        <p className="font-bold">Subject: {letter.subject}</p>
        <div className="space-y-3">
            <p>Respected Sir/Madam,</p>
            {letter.paragraphs.map((text, index) => <p key={index}>{text}</p>)}
        </div>
        <div className="text-right">
            <p>Yours faithfully,</p>
            {/* The same name follows in plain letters */}
            <p aria-hidden className="font-signature text-4xl leading-snug text-[#1b2f7a]">{letter.name}</p>
            <p>{letter.name}<br />{letter.designation}</p>
        </div>
    </article>
);

export default Letter;
