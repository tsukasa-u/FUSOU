import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { DEFAULT_CONFIG_VALUES } from "../../components/settings/config_schema";
import { SetupWizardModal } from "../../components/settings/wizard/SetupWizardModal";

const meta: Meta<typeof SetupWizardModal> = {
  title: "Settings/SetupWizardModal",
  component: SetupWizardModal,
  parameters: {
    layout: "fullscreen",
  },
};

export default meta;
type Story = StoryObj<typeof SetupWizardModal>;

export const FirstInstall: Story = {
  args: {
    open: true,
    triggerReason: "first_install",
    hasExistingConfig: false,
    initialValues: { ...DEFAULT_CONFIG_VALUES },
    onSave: () => {},
    onSkip: () => {},
    onRestartNow: () => {},
    onCloseAfterSave: () => {},
  },
};

export const ExistingConfigMigration: Story = {
  args: {
    open: true,
    triggerReason: "wizard_introduced",
    hasExistingConfig: true,
    initialValues: {
      ...DEFAULT_CONFIG_VALUES,
      "app.language.locale": "ja",
      "proxy.network.proxy_server_port": 3128,
      "app.ui.fleets.show_condition_value": false,
      "app.database.allow_data_to_local": true,
    },
    onSave: () => {},
    onSkip: () => {},
    onRestartNow: () => {},
    onCloseAfterSave: () => {},
  },
};

export const RestartPromptAfterSave: Story = {
  args: {
    open: true,
    triggerReason: "first_install",
    hasExistingConfig: false,
    initialValues: { ...DEFAULT_CONFIG_VALUES },
    completedPendingRestartKeys: [
      "app.auth.allow_auth",
      "proxy.network.proxy_server_port",
    ],
    onSave: () => {},
    onSkip: () => {},
    onRestartNow: () => {},
    onCloseAfterSave: () => {},
  },
};
