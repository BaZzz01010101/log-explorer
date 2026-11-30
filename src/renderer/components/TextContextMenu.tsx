import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  IconArrowBackUp,
  IconArrowForwardUp,
  IconBackspace,
  IconClipboard,
  IconCopy,
  IconCut,
  IconSelectAll,
} from "@tabler/icons-react";
import { Menu } from "./AppMenu";
import { MenuShortcut } from "./MenuShortcut";
import {
  editControl,
  editHistoryState,
  replayEdit,
  type EditControl,
} from "../scoped-edit-history";

/** Longest label text that Copy offers without a selection. */
const LABEL_LIMIT = 2000;

interface Target {
  x: number;
  y: number;
  control?: EditControl;
  /** The control's selection when the menu opened. */
  range?: [number, number];
  text: string;
  undo?: boolean;
  redo?: boolean;
}

/** Text the context menu copies from a non-editable element. */
function labelText(element: Element): string {
  const selected = window.getSelection()?.toString() ?? "";
  if (selected.trim()) return selected;
  const text = element instanceof HTMLElement ? element.innerText.trim() : "";
  return text.length <= LABEL_LIMIT ? text : "";
}

/**
 * The standard Undo, Redo, Cut, Copy, Paste, Delete and Select all menu of
 * edit fields, and Copy for other text. Menus of the app's own components
 * prevent the default action first and take precedence.
 */
export function TextContextMenu() {
  const [target, setTarget] = useState<Target | null>(null);
  const acted = useRef(false);
  useEffect(() => {
    const open = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target.closest('[role="menu"],[data-no-text-menu]')) return;
      const control = editControl(event.target);
      if (control?.disabled) return;
      const text = control
        ? control.value.slice(
            control.selectionStart ?? 0,
            control.selectionEnd ?? 0,
          )
        : labelText(event.target);
      if (!control && !text) return;
      event.preventDefault();
      // The context menu key reports no pointer position.
      const box = (control ?? event.target).getBoundingClientRect();
      const keyboard =
        event.button !== 2 ||
        (event.clientX === 0 && event.clientY === 0) ||
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom;
      acted.current = false;
      setTarget({
        x: keyboard ? box.left + 8 : event.clientX,
        y: keyboard ? box.bottom : event.clientY,
        control: control ?? undefined,
        range: control
          ? [control.selectionStart ?? 0, control.selectionEnd ?? 0]
          : undefined,
        text,
        ...(control ? editHistoryState(control) : {}),
      });
    };
    document.addEventListener("contextmenu", open);
    return () => document.removeEventListener("contextmenu", open);
  }, []);
  const control = target?.control;
  /** Gives the field its focus and selection back before an edit. */
  const restore = () => {
    if (!control || !target?.range) return;
    control.focus({ preventScroll: true });
    control.setSelectionRange(...target.range);
  };
  const run = (action: () => void | Promise<void>) => () => {
    acted.current = true;
    void action();
  };
  const item = (
    label: string,
    icon: ReactNode,
    shortcut: string,
    action: () => void | Promise<void>,
    disabled = false,
  ) => (
    <Menu.Item
      leftSection={icon}
      rightSection={<MenuShortcut shortcut={shortcut} />}
      disabled={disabled}
      onClick={run(action)}
    >
      {label}
    </Menu.Item>
  );
  const editable = control && !control.readOnly;
  const hidden = control?.type === "password";
  const selected = Boolean(target?.text);
  return (
    <Menu
      withinPortal
      position="bottom-start"
      hideDetached={false}
      width={220}
      opened={target !== null}
      onChange={(opened) => {
        if (opened) return;
        if (!acted.current) restore();
        setTarget(null);
      }}
      returnFocus={false}
    >
      <Menu.Target>
        <span
          aria-hidden="true"
          style={{
            position: "fixed",
            left: target?.x ?? 0,
            top: target?.y ?? 0,
            width: 0,
            height: 0,
            pointerEvents: "none",
          }}
        />
      </Menu.Target>
      <Menu.Dropdown aria-label="Edit">
        {editable && (
          <>
            {item(
              "Undo",
              <IconArrowBackUp size={14} />,
              "Control+Z",
              () => {
                restore();
                replayEdit(control, false);
              },
              !target?.undo,
            )}
            {item(
              "Redo",
              <IconArrowForwardUp size={14} />,
              "Control+Y",
              () => {
                restore();
                replayEdit(control, true);
              },
              !target?.redo,
            )}
            <Menu.Divider />
          </>
        )}
        {editable &&
          !hidden &&
          item(
            "Cut",
            <IconCut size={14} />,
            "Control+X",
            async () => {
              await window.explorer.copy(target!.text);
              restore();
              document.execCommand("delete");
            },
            !selected,
          )}
        {!hidden &&
          item(
            "Copy",
            <IconCopy size={14} />,
            "Control+C",
            async () => {
              await window.explorer.copy(target!.text);
              restore();
            },
            !selected,
          )}
        {editable &&
          item("Paste", <IconClipboard size={14} />, "Control+V", async () => {
            const text = await window.explorer.pasteText();
            restore();
            if (text) document.execCommand("insertText", false, text);
          })}
        {editable &&
          item(
            "Delete",
            <IconBackspace size={14} />,
            "Delete",
            () => {
              restore();
              document.execCommand("delete");
            },
            !selected,
          )}
        {control && (
          <>
            <Menu.Divider />
            {item(
              "Select all",
              <IconSelectAll size={14} />,
              "Control+A",
              () => {
                control.focus({ preventScroll: true });
                control.select();
              },
              !control.value,
            )}
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
