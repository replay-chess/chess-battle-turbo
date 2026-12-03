"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { Settings } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuLinkItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { useFlag } from "@/lib/flags/client";
import { accountMenuItemsV3 } from "@/lib/nav/destinations";
import type { ShellUser } from "@/lib/shell/types";
import { cn } from "@/lib/utils";
import { useAccountInstall } from "./AccountInstall.pwa-off";
import { useAccountActions, type AccountItem } from "./useAccountActions";
import { useDeferredAction } from "./useDeferredAction";

/** Name and rating line at the top of the menu and the sheet. Non-interactive. */
function AccountHeader({ user }: { user: ShellUser }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-b border-cb-border px-3.5 pt-2 pb-2.5">
      <span className="truncate text-ui font-medium text-cb-text">{user.name}</span>
      {user.ratingLabel ? (
        <span className="font-mono text-[0.6875rem] tracking-[0.08em] text-cb-text-soft uppercase">
          {user.ratingLabel}
        </span>
      ) : null}
    </div>
  );
}

/** P10: the menu also carries the `account-v3` Settings link, which is not one of the shell's tracked actions. */
type MenuEntry = Omit<AccountItem, "id"> & { id: AccountItem["id"] | "settings" };

/** P10 (plan §13.0, WP0 0.4): the Settings link the menu leads with while `account-v3` is on. */
const SETTINGS_ITEM: MenuEntry = { id: "settings", label: "Settings", icon: Settings };

function Icon({ item }: { item: Pick<AccountItem, "icon"> }) {
  const I = item.icon;
  return <I aria-hidden="true" size={16} strokeWidth={2} className="text-cb-text-soft" />;
}

/**
 * The account menu: a Radix Menu beside the sidebar/rail gear, or a bottom
 * Sheet from the phone top-bar avatar. Both read one list (useAccountActions).
 */
export function AccountMenu({
  user,
  demo = false,
  variant,
  trigger,
}: {
  user: ShellUser;
  demo?: boolean;
  variant: "menu" | "sheet";
  /** The trigger element (rendered asChild). */
  trigger: React.ReactElement;
}) {
  const actions = useAccountActions(user, { demo });
  // "Install App": today's item and IOSInstallModal, or with NEXT_PUBLIC_PWA_V3 the v3 install prompt (variant point).
  const { items: baseItems, dialog: modal } = useAccountInstall(actions.items, actions.iosInstall, demo);
  // P10: with `account-v3` Settings, Membership (/settings/membership) and Connected Accounts lead; off → unchanged.
  const accountV3 = useFlag("account-v3");
  const items: MenuEntry[] = accountV3 ? accountMenuItemsV3<MenuEntry>(baseItems, SETTINGS_ITEM, demo) : baseItems;
  const { defer, onCloseAutoFocus } = useDeferredAction();
  const [sheetOpen, setSheetOpen] = useState(false);

  if (variant === "menu") {
    return (
      <>
        <Menu>
          <MenuTrigger asChild>{trigger}</MenuTrigger>
          <MenuContent side="right" align="end" data-testid="account-menu" onCloseAutoFocus={onCloseAutoFocus}>
            <AccountHeader user={user} />
            {items.map((item) => (
              <Fragment key={item.id}>
                {item.separatorBefore ? <MenuSeparator /> : null}
                {item.href ? (
                  <MenuLinkItem
                    href={item.href}
                    icon={<Icon item={item} />}
                    data-testid={`account-item-${item.id}`}
                    onSelect={() => {
                      item.run?.();
                      if (item.afterClose) defer(item.afterClose);
                    }}
                  >
                    {item.label}
                  </MenuLinkItem>
                ) : (
                  <MenuItem
                    icon={<Icon item={item} />}
                    disabled={item.disabled}
                    data-testid={`account-item-${item.id}`}
                    onSelect={() => {
                      if (!item.run) return;
                      if (item.deferred) defer(item.run);
                      else item.run();
                    }}
                  >
                    {item.label}
                  </MenuItem>
                )}
              </Fragment>
            ))}
          </MenuContent>
        </Menu>
        {modal}
      </>
    );
  }

  const rowClass =
    "flex min-h-12 w-full items-center gap-3 px-1 text-left text-body text-cb-text hover:bg-cb-fill active:bg-cb-fill focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:text-cb-text-disabled [-webkit-tap-highlight-color:transparent]";

  return (
    <>
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent title="Account" data-testid="account-sheet" onCloseAutoFocus={onCloseAutoFocus}>
          <AccountHeader user={user} />
          <ul className="flex flex-col py-1">
            {items.map((item) => (
              <li key={item.id} className={cn(item.separatorBefore && "mt-1 border-t border-cb-border pt-1")}>
                {item.href ? (
                  <Link
                    href={item.href}
                    data-testid={`account-item-${item.id}`}
                    className={rowClass}
                    onClick={() => {
                      item.run?.();
                      if (item.afterClose) defer(item.afterClose);
                      setSheetOpen(false);
                    }}
                  >
                    <Icon item={item} />
                    {item.label}
                  </Link>
                ) : (
                  <button
                    type="button"
                    data-testid={`account-item-${item.id}`}
                    disabled={item.disabled}
                    aria-disabled={item.disabled || undefined}
                    className={rowClass}
                    onClick={() => {
                      if (item.run) {
                        if (item.deferred) defer(item.run);
                        else item.run();
                      }
                      setSheetOpen(false);
                    }}
                  >
                    <Icon item={item} />
                    {item.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>
      {modal}
    </>
  );
}
