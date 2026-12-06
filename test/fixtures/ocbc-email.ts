// SYNTHETIC examples: all recipients, amounts, account suffixes and IDs are invented.
const fields = (time: string, amount: string, extra = "") => `Date : 24 Nov 2026
Time : ${time}
Amount : SGD ${amount}
From your account : OCBC FRANK Account (-991234)
${extra}Reference number : SYNTHETIC-REF-001`;
export const ocbcMobile = `Dear Valued Customer
The following PayNow transfer has been made to TEST PERSON using his/her Mobile (+******9876).
${fields("13:44 PM SGT", "24.50")}
If you have any questions, please call our hotline.`;
export const ocbcUen = `Dear Valued Customer
The following PayNow transfer has been made to TEST SHOP (CENTRAL) PTE. LTD. using their Unique Entity Number (UEN) 200000000Z.
${fields("18:53 PM SGT", "7.20")}`;
export const ocbcNets = `Dear Valued Customer
The following NETS QR payment has been made:
${fields("01:22pm SGT", "15.60", "To : TEST NOODLE SHOP\nNETS merchant ID : 99900000000\nNETS Stan ID : 000000\n")}`;
