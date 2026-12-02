/**
 * Lines the person reads while recording. Each one is about 10 seconds aloud and mixes many different sounds, so the recording works
 * for the face (mouth shapes) and as a voice sample. Some are Hindi and Hinglish (written in English letters).
 */
export const RECORDING_SCRIPTS: string[] = [
  "Hello, my name is the person you see on screen. Today is a good day to talk about how technology can help people save time and speak with confidence.",
  "The quick brown fox jumps over the lazy dog, while seven bright balloons float above the old wooden bridge near the river.",
  "I would like to book a meeting for next Thursday afternoon. Please let me know which time works best, and I will confirm it right away.",
  "Thank you for calling. How can I help you today? If you tell me a little about your question, I will find the right answer for you.",
  "Last summer we travelled to the mountains, where the air was cold and clear, and every morning started with hot tea and a long walk.",
  "Please speak slowly and clearly. Numbers like one, two, three, four, five, six, seven, eight, nine and ten are easy to read out loud.",
  "Good morning everyone. Our team has built something simple and useful, and I am excited to show you how it works in just a few minutes.",
  "Namaste, main aapki kya madad kar sakta hoon? Kripya apna sawaal batayein, main turant aapko sahi jawab dene ki koshish karunga.",
  "Aaj ka mausam bahut accha hai, isliye hum sab shaam ko bahar ghoomne jayenge aur chai peene ke baad ghar wapas aayenge.",
  "Hello ji, main Bizfy se bol raha hoon. Aapne hamari service ke baare mein poocha tha, toh main aapko thodi si jaankari dena chahta tha.",
  "Technology changes quickly, but good service never goes out of style. Listen carefully, answer honestly, and always say thank you.",
  "My favourite things are fresh coffee, quiet mornings, a good book, and a long conversation with a friend who really listens.",
  "Welcome to our company. We offer friendly support, fair prices, and clear answers, every day of the week, from morning until evening.",
  "Could you please repeat that? I want to be sure I have understood your name, your phone number, and the day that suits you best.",
  "Kal subah mujhe office jaana hai, lekin aaj raat main apne parivaar ke saath khana khaunga aur thodi der film bhi dekhunga.",
  "Every great journey begins with a single step. Take a deep breath, smile, look at the camera, and say what you really want to say.",
];

/** A script that is not `not` (so the next one is never the same as the one just shown). */
export function randomScript(not?: string): string {
  const pool = RECORDING_SCRIPTS.filter((s) => s !== not);
  return pool[Math.floor(Math.random() * pool.length)]!;
}
