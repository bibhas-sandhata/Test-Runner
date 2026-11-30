export type NotificationType = 'run_complete' | 'run_complete_with_failures' | 'run_failed';

export interface Notification {
  id: string;
  type: NotificationType;
  message: string;
  run_id: string | null;
  created_at: string;
}
