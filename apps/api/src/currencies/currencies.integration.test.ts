import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../app.js";

const app = createApp();

describe("GET /v1/currencies", () => {
  it("returns the available currencies without auth", async () => {
    const res = await request(app).get("/v1/currencies");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [
        { code: "USD", label: "Dólar", symbol: "$", inlineName: "dólares" },
        { code: "VES", label: "Bolívar", symbol: "Bs", inlineName: "bolívares" },
        { code: "PEN", label: "Sol", symbol: "S/", inlineName: "soles" },
      ],
    });
  });
});
