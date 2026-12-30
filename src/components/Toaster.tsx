import { useToast } from "@/lib/toast";
import { Toast } from "@/components/ui";

/**
 * App-wide toast host. Rendered once in the shell so any screen (or a library
 * helper such as share/export) can surface feedback with `notify(text, tone)`.
 */
export default function Toaster() {
  const message = useToast((s) => s.message);
  const hide = useToast((s) => s.hide);
  if (!message) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-3">
      <button
        type="button"
        onClick={hide}
        className="animate-pop pointer-events-auto max-w-full rounded-xl bg-white/95 p-1 shadow-lg shadow-slate-900/20 backdrop-blur dark:bg-slate-900/95"
        aria-live="polite"
      >
        <Toast tone={message.tone}>{message.text}</Toast>
      </button>
    </div>
  );
}
