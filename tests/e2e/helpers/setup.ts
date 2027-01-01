import { disposeTestDaemons } from "@windilo/test-harness/helpers/daemon-process";
import { afterAll } from "vitest";

afterAll(() => disposeTestDaemons());
