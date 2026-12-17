import { describe, expect, it } from "vitest";

import {
  DM_INSERT_DENIED_MESSAGE,
  DM_NOT_FRIENDS_MESSAGE,
  dmErrorMessage,
} from "./dm-error";

describe("dmErrorMessage", () => {
  it("maps the get_or_create_dm_thread 'not friends' exception", () => {
    expect(dmErrorMessage({ message: "not friends", code: "P0001" })).toBe(
      DM_NOT_FRIENDS_MESSAGE,
    );
  });

  it("maps an RLS rejection on the dm_messages insert", () => {
    expect(
      dmErrorMessage({
        message:
          'new row violates row-level security policy for table "dm_messages"',
        code: "42501",
      }),
    ).toBe(DM_INSERT_DENIED_MESSAGE);
  });

  it("keeps any other error message as is", () => {
    expect(dmErrorMessage({ message: "network down" })).toBe("network down");
    expect(dmErrorMessage({ message: "boom", code: "23505" })).toBe("boom");
  });
});
