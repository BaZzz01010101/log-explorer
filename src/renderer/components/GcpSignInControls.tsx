import { useEffect, useRef } from "react";
import { Button, Text } from "@mantine/core";
import "./gcp-sign-in-controls.css";

/** Time after a switch between Sign in and Cancel in which clicks do nothing. */
const SWITCH_GUARD_MS = 500;

/** One button that becomes Cancel while the browser sign-in is open. */
export function GcpSignInControls({
  signingIn,
  compact = false,
  onSignIn,
  onCancel,
}: {
  signingIn: boolean;
  compact?: boolean;
  onSignIn(): void;
  onCancel(): void;
}) {
  const shown = useRef(signingIn);
  const switched = useRef(-Infinity);
  useEffect(() => {
    if (shown.current === signingIn) return;
    shown.current = signingIn;
    switched.current = performance.now();
  }, [signingIn]);
  return (
    <div
      className={`gcp-sign-in-controls${compact ? " compact" : ""}`}
      data-waiting={signingIn || undefined}
    >
      <div className="gcp-sign-in-layout">
        <Button
          className="gcp-sign-in-button"
          size={compact ? "compact-xs" : "sm"}
          variant={signingIn ? "default" : "filled"}
          onClick={() => {
            if (performance.now() - switched.current < SWITCH_GUARD_MS) return;
            if (signingIn) onCancel();
            else onSignIn();
          }}
        >
          {signingIn ? "Cancel" : "Sign in"}
        </Button>
        {signingIn && (
          <Text size="xs" className="gcp-sign-in-hint" role="status">
            Continue in your browser
          </Text>
        )}
      </div>
    </div>
  );
}
