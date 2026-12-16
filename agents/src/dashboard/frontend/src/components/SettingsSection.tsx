// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
// SPDX-License-Identifier: Apache-2.0
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { type ReactNode, useId } from 'react';

/** Keep drafts mounted while closed; one deliberate disclosure at a time. */
export function SettingsSection({
  title,
  hint,
  icon: Icon,
  open,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  icon: LucideIcon;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <details className="settings-section" open={open}>
      <summary
        id={id}
        onClick={(event) => {
          event.preventDefault();
          onToggle();
        }}
      >
        <span className="settings-section-icon">
          <Icon size={20} aria-hidden="true" />
        </span>
        <span className="settings-section-copy">
          <strong>{title}</strong>
          <span>{hint}</span>
        </span>
        <ChevronRight className="settings-section-chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="settings-section-body" role="region" aria-labelledby={id}>
        {children}
      </div>
    </details>
  );
}
