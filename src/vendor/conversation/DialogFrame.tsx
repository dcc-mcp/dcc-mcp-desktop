import type { ReactNode } from 'react';

type Frame = { children: ReactNode; className?: string };

function classes(base: string, extra?: string) {
  return extra ? base + ' ' + extra : base;
}

function present(slot: ReactNode) {
  return slot != null && typeof slot !== 'boolean';
}

/** Presentation slots only. Consumers own labels, controls, focus and live regions. */
export function DialogIdentity({avatar, title, status, actions, className}: {
  avatar?: ReactNode; title: ReactNode; status?: ReactNode; actions?: ReactNode; className?: string;
}) {
  return <div className={classes('dc-dialog-identity', className)}>
    {present(avatar) && <div className="dc-dialog-avatar">{avatar}</div>}
    <div className="dc-dialog-heading">
      <div className="dc-dialog-title">{title}</div>
      {present(status) && <div className="dc-dialog-status">{status}</div>}
    </div>
    {present(actions) && <div className="dc-dialog-actions">{actions}</div>}
  </div>;
}

export function UserBubble({children, className}: Frame) {
  return <div className={classes('dc-user-bubble', className)}>{children}</div>;
}

export function AssistantReplyFrame({identity, children, actions, className}: Frame & {
  identity?: ReactNode; actions?: ReactNode;
}) {
  return <div className={classes('dc-assistant-reply', className)}>
    {present(identity) && <div className="dc-reply-identity">{identity}</div>}
    <div className="dc-reply-content">{children}</div>
    {present(actions) && <div className="dc-reply-actions">{actions}</div>}
  </div>;
}

export function ComposerFrame({children, toolbar, actions, footer, disabled, className}: Frame & {
  toolbar?: ReactNode; actions?: ReactNode; footer?: ReactNode; disabled?: boolean;
}) {
  return <div className={classes('dc-composer-frame', className)} data-disabled={disabled || undefined}>
    <div className="dc-composer-content">{children}</div>
    {present(footer) ? footer : (present(toolbar) || present(actions)) && <div className="dc-composer-bottom">
      {present(toolbar) && <div className="dc-composer-toolbar">{toolbar}</div>}
      {present(actions) && <div className="dc-composer-actions">{actions}</div>}
    </div>}
  </div>;
}
