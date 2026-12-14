import { Select as SelectPrimitive } from "bits-ui";
import Trigger from "./select-trigger.svelte";
import Content from "./select-content.svelte";
import Item from "./select-item.svelte";
import GroupHeading from "./select-group-heading.svelte";

const Root = SelectPrimitive.Root;
const Group = SelectPrimitive.Group;

export { Root, Trigger, Content, Item, Group, GroupHeading };
