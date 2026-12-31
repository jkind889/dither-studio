import type { ReactNode } from 'react';

interface SectionProps {
  title: string;
  /** Shown at the right of the title */
  status: ReactNode;
  children: ReactNode;
}

/** One titled block of the sidebar */
export function Section({ title, status, children }: SectionProps) {
  return (
    <section className="section">
      <div className="section-header">
        <span>{title}</span>
        <span>{status}</span>
      </div>
      {children}
    </section>
  );
}
