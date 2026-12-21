// Иконки меню — те же, что в образце panel-dark.html.
import type { ReactNode } from "react";
const I = ({ d }: { d: ReactNode }) => <svg viewBox="0 0 24 24">{d}</svg>;

export const icons = {
  videos: <I d={<><rect x="3" y="4" width="5" height="16" /><rect x="10" y="4" width="5" height="10" /><rect x="17" y="4" width="4" height="13" /></>} />,
  approval: <I d={<path d="M4 12l5 5L20 6" />} />,
  calendar: <I d={<><rect x="3" y="5" width="18" height="16" /><path d="M3 10h18M8 3v4M16 3v4" /></>} />,
  reports: <I d={<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />} />,
  ideas: <I d={<path d="M9 18h6M10 21h4M12 3a6 6 0 00-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0012 3z" />} />,
  bell: <I d={<path d="M6 16V11a6 6 0 1112 0v5l2 2H4zM10 21h4" />} />,
  settings: <I d={<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2" /></>} />,
  keys: <I d={<><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M15 8l2 2" /></>} />,
  journal: <I d={<><path d="M5 3h11l3 3v15H5z" /><path d="M9 9h6M9 13h6M9 17h4" /></>} />,
  devices: <I d={<><rect x="2" y="4" width="14" height="10" rx="1" /><path d="M6 18h6M9 14v4" /><rect x="17" y="9" width="5" height="11" rx="1" /></>} />,
  more: <I d={<><circle cx="5" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="19" cy="12" r="1.5" /></>} />,
  logout: <I d={<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" />} />,
  people: <I d={<path d="M9 12a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 11a3 3 0 100-6M22 21c0-3-2-5-5-5" />} />,
  plus: <I d={<path d="M12 5v14M5 12h14" />} />,
  spark: <I d={<path d="M12 3l2 5.5L19.5 10 14 12l-2 5.5L10 12 4.5 10 10 8.5zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z" />} />,
  disk: <I d={<><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>} />,
};
