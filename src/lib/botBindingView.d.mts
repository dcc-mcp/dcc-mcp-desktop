import type { BotChannelBinding } from '../types/workbench';

type BindingView = Omit<BotChannelBinding, 'appId' | 'webhookUrl' | 'secretSign' | 'verificationToken'>;

export function publicBotBinding(row: BotChannelBinding): BindingView;
export function publicBotBindings(rows: unknown): BindingView[];
