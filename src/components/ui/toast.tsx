'use client';

import { createContext, useCallback, useContext, useState } from 'react';
import { CircleCheck, TriangleAlert, X } from 'lucide-react';

type Toast = { id: number; text: string; bad: boolean };
const ToastContext = createContext<(text: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const show = useCallback(
    (text: string, bad = false) => {
      const id = Date.now() + Math.random();
      setToasts((all) => [...all.slice(-2), { id, text, bad }]);
      setTimeout(() => dismiss(id), bad ? 9000 : 4500);
    },
    [dismiss],
  );
  return (
    <ToastContext value={show}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-center gap-2"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex max-w-lg items-start gap-3 rounded-md bg-ink px-4 py-3 text-bg shadow-lg"
          >
            {toast.bad ? (
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck className="mt-0.5 size-4 shrink-0" />
            )}
            <span className="min-w-0 break-words">{toast.text}</span>
            <button type="button" onClick={() => dismiss(toast.id)} aria-label="Dismiss" className="-m-1 p-1">
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext>
  );
}
