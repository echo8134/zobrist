import { expect, test } from "vitest";
import { searchText } from "./searchText";

test("accents and special letters become the plain letters that players type", () => {
  for (const [name, plain] of [
    ["Müller, Jörg", "muller, jorg"],
    ["Mu\u0308ller, Eva", "muller, eva"],
    ["Sørensen, Bjørn", "sorensen, bjorn"],
    ["Łukasz Żółć", "lukasz zolc"],
    ["Đorđe Šarić", "dorde saric"],
    ["José Peña", "jose pena"],
    ["Þór Guðmundsson", "thor gudmundsson"],
    ["Ağrı Işık", "agri isik"],
    ["İpek Şahin", "ipek sahin"],
    ["Nguyễn Đức", "nguyen duc"],
    ["WEIẞ, Cæsar", "weiss, caesar"],
    ["Český Œuvre", "cesky oeuvre"],
    ["Карпов, Андрей", "карпов, андреи"],
    ["ΠΑΠΑΣ", "παπασ"],
    ["Παπάς", "παπασ"],
    ["مُحَمَّد", "محمد"],
    ["דָּוִד", "דוד"],
  ] as const)
    expect(searchText(name)).toBe(plain);
});
