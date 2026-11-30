import { shortcutKeys } from "../../shared/shortcuts";

/** The keys of a menu item's shortcut, like `Ctrl + C`. */
export function MenuShortcut({
  shortcut,
  empty,
}: {
  shortcut: string | undefined;
  /** Shown when the action has no shortcut; nothing is shown otherwise. */
  empty?: string;
}) {
  const keys = shortcutKeys(shortcut ?? "");
  if (!keys.length && !empty) return null;
  return (
    <span className="application-menu-shortcut" aria-hidden="true">
      {keys.length
        ? keys.map((key, index) => (
            <span className="application-menu-key-part" key={index}>
              {index > 0 && (
                <span className="application-menu-key-separator">+</span>
              )}
              <kbd>{key}</kbd>
            </span>
          ))
        : empty}
    </span>
  );
}
