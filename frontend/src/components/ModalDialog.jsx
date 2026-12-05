import { useEffect, useRef } from "react";

/**
 * Accessible wrapper around the native HTML <dialog> modal element.
 * Handles top-layer presentation via showModal(), Esc/back-gesture dismissal,
 * light dismiss (`closedby="any"` + fallback), and scroll-chaining prevention.
 */
const ModalDialog = ({
  isOpen,
  onClose,
  labelledBy,
  maxWidthClass = "max-w-md",
  children,
}) => {
  const dialogRef = useRef(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
    } else if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
  }, [isOpen]);

  // Fallback light-dismiss for browsers without native HTMLDialogElement `closedBy` support
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (event) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    const handlePointerDown = (event) => {
      pressedOutside = event.target === dialog && isOutside(event);
    };

    const handlePointerUp = (event) => {
      if (pressedOutside && event.target === dialog && isOutside(event)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", handlePointerDown);
    dialog.addEventListener("pointerup", handlePointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", handlePointerDown);
      dialog.removeEventListener("pointerup", handlePointerUp);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={labelledBy}
      onClose={() => {
        if (dialogRef.current) {
          dialogRef.current.returnValue = "";
        }
        onClose?.();
      }}
      className={`m-auto w-[calc(100%-2rem)] ${maxWidthClass} bg-transparent p-0 border-0 text-zinc-100 focus:outline-none`}
    >
      {isOpen ? children : null}
    </dialog>
  );
};

export default ModalDialog;
