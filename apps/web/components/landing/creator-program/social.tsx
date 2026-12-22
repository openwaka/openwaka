import type { Platform } from "./post";

export function SocialIcon({ name }: { name: Platform }) {
  const marks = {
    LinkedIn: <><rect width="24" height="24" rx="3" fill="#0a66c2" /><circle fill="white" cx="5.6" cy="5.9" r="1.9" /><path fill="white" d="M4 9h3.2v11H4zM9.5 9h3.1v1.5c.8-1.2 2-1.8 3.6-1.8 3 0 4.1 1.9 4.1 5.2V20H17v-5.6c0-1.6-.2-2.8-1.9-2.8-1.8 0-2.2 1.3-2.2 3V20H9.5z" /></>,
    X: <path d="M1.6 2h6.6l5.2 6.9L19.6 2h2.3l-7.5 8.2L22.7 22h-6.6l-5.8-7.9L3.2 22H1l8.3-9.2zm3.2 1.7 12.2 16.6h2.4L7.2 3.7z" fill="#111" fillRule="evenodd" />,
    Instagram: <><rect x="1" y="1" width="22" height="22" rx="6.6" fill="#e23567" /><rect x="4.2" y="4.2" width="15.6" height="15.6" rx="4.5" fill="none" stroke="white" strokeWidth="1.7" /><circle cx="12" cy="12" r="3.8" stroke="white" strokeWidth="1.7" fill="none" /><circle cx="16.9" cy="7.2" r="1.15" fill="white" /></>,
    YouTube: <><rect y="3.5" width="24" height="17" rx="5" fill="#f10b16" /><path d="m10 8 6.5 4-6.5 4z" fill="white" /></>,
    TikTok: <path fill="#141414" d="M13.2 1H17a5.7 5.7 0 0 0 5.5 5.6v4a9.4 9.4 0 0 1-5.4-1.8v7a7 7 0 1 1-7.9-6.9v4.1a3 3 0 1 0 4 2.8z" />,
  };
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24">{marks[name]}</svg>;
}
