type ModalLoadingProps = {
  open: boolean;
  cancelProcess: () => void;
  progress: number;
  totalImages: number;
};

const ModalLoading = ({
  open,
  cancelProcess,
  progress,
  totalImages,
}: ModalLoadingProps) => {
  if (!open) return null;

  const done = Math.min(Math.max(progress, 0), Math.max(totalImages, 0));
  const percentage =
    totalImages > 0 ? Math.round((done / totalImages) * 100) : 0;
  const starting = done === 0;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="loading-title"
        className="w-full max-w-[420px] bg-white dark:bg-gray-900 rounded-2xl shadow-2xl p-8 flex flex-col items-center gap-6 border border-gray-100 dark:border-gray-800"
      >
        <div className="relative flex items-center justify-center w-16 h-16">
          <svg
            className={`absolute inset-0 w-16 h-16 ${starting ? "animate-spin" : "-rotate-90"}`}
            viewBox="0 0 64 64"
          >
            <circle
              cx="32"
              cy="32"
              r="28"
              fill="none"
              strokeWidth="6"
              className="stroke-gray-200 dark:stroke-gray-800"
            />
            <circle
              cx="32"
              cy="32"
              r="28"
              fill="none"
              strokeWidth="6"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray="100"
              strokeDashoffset={starting ? 75 : 100 - percentage}
              className="stroke-indigo-500 transition-[stroke-dashoffset] duration-300"
            />
          </svg>
          {!starting && (
            <span className="text-sm font-bold text-indigo-600 dark:text-indigo-400">
              {percentage}%
            </span>
          )}
        </div>

        <div className="text-center" aria-live="polite">
          <p
            id="loading-title"
            className="text-lg font-semibold text-gray-800 dark:text-gray-100"
          >
            Processing images
          </p>
          <p className="text-sm text-gray-400 dark:text-gray-500 mt-1">
            {done} of {totalImages} complete
          </p>
        </div>

        <div className="w-full bg-gray-100 dark:bg-gray-800 rounded-full h-2 overflow-hidden">
          <div
            className="h-2 rounded-full bg-gradient-to-r from-indigo-500 to-purple-500 transition-all duration-300"
            style={{ width: `${percentage}%` }}
          />
        </div>

        <button
          type="button"
          onClick={cancelProcess}
          className="w-full py-2.5 rounded-xl text-sm font-semibold text-red-500 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
};

export default ModalLoading;
