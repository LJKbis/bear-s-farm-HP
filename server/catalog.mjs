// Product names and images are from the existing HP. No provisional price is used for billing.
export const catalog = [
  ["lettuce", "4種の彩りレタス", "nov-lettuce"],
  ["bouquet", "畑のサラダブーケ", "nov-bouquet"],
  ["mizuna", "彩り紫水菜", "nov-mizuna"],
  ["zucchini", "秋どりズッキーニ", "nov-zucchini"],
  ["flower-zucchini", "花付きズッキーニ", "nov-flower-zucchini"],
  ["herbs-one", "イタリアンパセリ・ルッコラ・セルバチカ", "nov-herbs-one"],
  ["herbs-two", "オレガノ・タイム", "nov-herbs-two"],
].map(([id, name, image]) => ({
  id,
  name,
  image: `assets/${id === "bouquet" ? "lettuce" : image}-720-v2.webp`,
}));
