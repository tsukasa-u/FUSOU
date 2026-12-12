import { DeckComponent } from "./deck";
import { useDeckPorts } from "../../utility/provider";
import { createMemo, For } from "solid-js";
import {
  createConfigDisclosure,
  isFleetVisible,
  useUiConfig,
} from "../../utility/ui_config";
import { t } from "../../utility/i18n";

export function DecksComponent() {
  const getFleetName = (id: number): string => {
    switch (id) {
      case 1:
        return t("fleet.first");
      case 2:
        return t("fleet.second");
      case 3:
        return t("fleet.third");
      case 4:
        return t("fleet.fourth");
      default:
        return `#${id}`;
    }
  };

  const uiConfig = useUiConfig();
  const [isOpen, onToggle] = createConfigDisclosure(
    () => uiConfig.fleet_tab.open_fleets,
  );
  const [decks] = useDeckPorts();

  const allDeckEntries = createMemo(() => Object.entries(decks.deck_ports));
  const visibleDeckEntries = createMemo(() =>
    allDeckEntries().filter(([id]) =>
      isFleetVisible(uiConfig.fleets, Number(id)),
    ),
  );

  return (
    <>
      <li>
        <details open={isOpen()} onToggle={onToggle}>
          <summary>{t("fleet.title")}</summary>
          <ul class="pl-0">
            <For
              each={visibleDeckEntries()}
              fallback={
                <li class="text-xs py-2">
                  {allDeckEntries().length > 0
                    ? t("fleet.all_hidden")
                    : t("fleet.loading")}
                </li>
              }
            >
              {(item) => (
                <>
                  <DeckComponent
                    deck_id={Number(item[0])}
                    fleet_name={getFleetName(Number(item[0]))}
                  />
                </>
              )}
            </For>
          </ul>
        </details>
      </li>
    </>
  );
}
