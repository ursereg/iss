// View kind -> component.
import type { Component } from "solid-js";
import type { Tab } from "../lib/layout";
import type { View } from "../lib/views";
import { ConfigFilesView } from "./config/ConfigFilesView";
import { IssueTab } from "./issue/IssueTab";
import { ProjectView } from "./project/ProjectView";
import { TodoView } from "./todo/TodoView";

export type ViewProps = { tab: Tab; focused: boolean };

export function viewComponent(v: View): Component<ViewProps> {
  switch (v.kind) {
    case "todo":
      return TodoView;
    case "project":
      return ProjectView;
    case "issue":
      return IssueTab;
    case "config":
      return ConfigFilesView;
  }
}
