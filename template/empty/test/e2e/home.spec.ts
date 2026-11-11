import { expect, test } from "@ingenioz-it/caits/testing/e2e";

test("Given a visitor, When they open the home page, Then it shows the name of the app", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My app");
});
