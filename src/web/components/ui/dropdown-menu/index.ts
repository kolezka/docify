import { DropdownMenu as DropdownMenuPrimitive } from "bits-ui";
import Content from "./dropdown-menu-content.svelte";
import Item from "./dropdown-menu-item.svelte";
import CheckboxItem from "./dropdown-menu-checkbox-item.svelte";
import RadioItem from "./dropdown-menu-radio-item.svelte";
import Label from "./dropdown-menu-label.svelte";
import Separator from "./dropdown-menu-separator.svelte";

const Root = DropdownMenuPrimitive.Root;
const Trigger = DropdownMenuPrimitive.Trigger;
const RadioGroup = DropdownMenuPrimitive.RadioGroup;
const Group = DropdownMenuPrimitive.Group;

export { Root, Trigger, Content, Item, CheckboxItem, RadioItem, RadioGroup, Group, Label, Separator };
