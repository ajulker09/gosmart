interface SubmitButtonProps {
  isLoading: boolean;
  idleLabel: string;
  loadingLabel: string;
}

export function SubmitButton({
  isLoading,
  idleLabel,
  loadingLabel,
}: SubmitButtonProps) {
  return (
    <button
      type="submit"
      disabled={isLoading}
      className="btn btn-primary w-full py-2.5 disabled:bg-blue-500 disabled:text-white"
    >
      {isLoading ? (
        <span
          aria-hidden="true"
          className="spinner"
        />
      ) : null}
      {isLoading ? loadingLabel : idleLabel}
    </button>
  );
}
