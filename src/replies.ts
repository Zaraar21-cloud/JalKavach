// Every automatic reply, word for word. Gemini never writes to the public: a reply must not
// promise a rescue that nobody has sent. A native speaker should check the Hindi and Telugu.
export type Lang = "en" | "hi" | "te";
export type Line = "hello" | "where" | "closer" | "got" | "many" | "pin" | "exact" | "added" | "person" | "unread" | "outside" | "sent" | "arrived" | "aboard" | "landed" | "closed" | "nocall" | "tips";

const lines: Record<Line, Record<Lang, string>> = {
  hello: {
    en: "JalKavach flood desk. Tell us where you are, how many people need help and how deep the water is. You can type, send a voice note or a photo, or share your location.",
    hi: "जलकवच बाढ़ सहायता। बताइए आप कहाँ हैं, कितने लोगों को मदद चाहिए और पानी कितना गहरा है। आप लिख सकते हैं, वॉइस नोट या फोटो भेज सकते हैं, या अपनी लोकेशन भेज सकते हैं।",
    te: "జలకవచ్ వరద సహాయం. మీరు ఎక్కడ ఉన్నారు, ఎంత మందికి సహాయం కావాలి, నీరు ఎంత లోతుగా ఉంది చెప్పండి. మీరు టైప్ చేయవచ్చు, వాయిస్ నోట్ లేదా ఫోటో పంపవచ్చు, లేదా మీ లొకేషన్ పంపవచ్చు.",
  },
  where: {
    en: "We read your message, but not where you are. Please send your location, or the nearest landmark.",
    hi: "आपका संदेश मिला, लेकिन जगह पता नहीं चली। कृपया अपनी लोकेशन या पास की कोई पहचान वाली जगह भेजें।",
    te: "మీ సందేశం అందింది, కానీ మీరు ఎక్కడ ఉన్నారో తెలియలేదు. దయచేసి మీ లొకేషన్ లేదా దగ్గరలోని గుర్తు పంపండి.",
  },
  closer: {
    en: "Your report is on the rescue map near {place}. Please send your exact location so that a crew can find you.",
    hi: "आपकी रिपोर्ट {place} के पास रेस्क्यू मैप पर है। कृपया अपनी सही लोकेशन भेजें ताकि टीम आपको ढूँढ सके।",
    te: "మీ రిపోర్ట్ {place} దగ్గర రెస్క్యూ మ్యాప్‌లో ఉంది. బృందం మిమ్మల్ని కనుగొనడానికి దయచేసి మీ ఖచ్చితమైన లొకేషన్ పంపండి.",
  },
  got: {
    en: "Your report is on the rescue map: {place}. The desk will review it.",
    hi: "आपकी रिपोर्ट रेस्क्यू मैप पर है: {place}। कंट्रोल रूम इसे देखेगा।",
    te: "మీ రిపోర్ట్ రెస్క్యూ మ్యాప్‌లో ఉంది: {place}. కంట్రోల్ రూమ్ దీన్ని చూస్తుంది.",
  },
  many: { en: "How many people need help?", hi: "कितने लोगों को मदद चाहिए?", te: "ఎంత మందికి సహాయం కావాలి?" },
  pin: {
    en: "We have your location. What is happening, and how many people need help?",
    hi: "आपकी लोकेशन मिल गई। क्या हो रहा है और कितने लोगों को मदद चाहिए?",
    te: "మీ లొకేషన్ అందింది. ఏం జరుగుతోంది, ఎంత మందికి సహాయం కావాలి?",
  },
  exact: { en: "Thank you. We now have your exact location.", hi: "धन्यवाद। आपकी सही लोकेशन मिल गई।", te: "ధన్యవాదాలు. మీ ఖచ్చితమైన లొకేషన్ అందింది." },
  added: { en: "Thank you. We added this to your report.", hi: "धन्यवाद। हमने इसे आपकी रिपोर्ट में जोड़ दिया।", te: "ధన్యవాదాలు. దీన్ని మీ రిపోర్ట్‌కు జోడించాము." },
  person: { en: "Someone at the desk will read your message.", hi: "कंट्रोल रूम से कोई आपका संदेश पढ़ेगा।", te: "కంట్రోల్ రూమ్‌లో ఒకరు మీ సందేశం చదువుతారు." },
  unread: {
    en: "We could not read this. Please type your message, with your location and the number of people.",
    hi: "हम इसे पढ़ नहीं पाए। कृपया लिखकर भेजें, साथ में अपनी जगह और लोगों की संख्या बताएँ।",
    te: "దీన్ని చదవలేకపోయాము. దయచేసి మీ స్థలం, ఎంత మంది ఉన్నారో టైప్ చేసి పంపండి.",
  },
  outside: { en: "This desk covers Hyderabad only, so we cannot help at that place.", hi: "यह डेस्क केवल हैदराबाद के लिए है, इसलिए हम उस जगह मदद नहीं कर सकते।", te: "ఈ డెస్క్ హైదరాబాద్‌కు మాత్రమే, కాబట్టి ఆ ప్రదేశంలో సహాయం చేయలేము." },
  sent: { en: "{crew} is on the way to you.", hi: "{crew} आपकी ओर आ रही है।", te: "{crew} మీ దగ్గరకు వస్తోంది." },
  arrived: { en: "{crew} has arrived.", hi: "{crew} पहुँच गई है।", te: "{crew} చేరుకుంది." },
  aboard: { en: "You are on board. Going to {place}.", hi: "आप सवार हैं। {place} जा रहे हैं।", te: "మీరు ఎక్కారు. {place} కు వెళ్తున్నారు." },
  landed: { en: "Everyone on your report has been dropped at safety.", hi: "आपकी रिपोर्ट के सभी लोग सुरक्षित जगह पहुँच गए हैं।", te: "మీ రిపోర్ట్‌లోని అందరూ సురక్షిత ప్రదేశానికి చేరుకున్నారు." },
  // Follows NDMA India's flood advice and ready.gov. It must never suggest that help is already coming.
  tips: {
    en: "Stay safe now:\n1. Go to the highest floor. Go on the roof only if you must, and signal from there.\n2. Do not touch anything electric if you are wet or standing in water. Switch off the mains only if it is dry there.\n3. Do not walk, swim or drive through the water.\n4. Do not eat or drink anything the flood water touched.\n5. Save your phone battery.",
    hi: "अभी सुरक्षित रहें:\n1. सबसे ऊपर की मंज़िल पर जाएँ। छत पर तभी जाएँ जब ज़रूरी हो, और वहाँ से इशारा करें।\n2. गीले हों या पानी में खड़े हों तो बिजली की कोई चीज़ न छुएँ। मेन स्विच तभी बंद करें जब वहाँ सूखा हो।\n3. पानी में न चलें, न तैरें, न गाड़ी चलाएँ।\n4. बाढ़ का पानी जिस खाने या पानी को छू गया हो, उसे न लें।\n5. फ़ोन की बैटरी बचाएँ।",
    te: "ఇప్పుడు సురక్షితంగా ఉండండి:\n1. అన్నిటికంటే పై అంతస్తుకు వెళ్లండి. తప్పనిసరి అయితేనే మేడ పైకి వెళ్లి, అక్కడి నుంచి సైగ చేయండి.\n2. తడిగా ఉన్నా, నీటిలో నిలబడి ఉన్నా కరెంటు వస్తువులను తాకకండి. అక్కడ పొడిగా ఉంటేనే మెయిన్ స్విచ్ ఆపండి.\n3. నీటిలో నడవకండి, ఈదకండి, వాహనం నడపకండి.\n4. వరద నీరు తగిలిన ఆహారం, నీరు తీసుకోకండి.\n5. ఫోన్ బ్యాటరీ ఆదా చేయండి.",
  },
  nocall: { en: "We could not call you. Text us where you are, how many people need help and how deep the water is.", hi: "हम आपको कॉल नहीं कर पाए। लिखकर बताइए आप कहाँ हैं, कितने लोगों को मदद चाहिए और पानी कितना गहरा है।", te: "మీకు కాల్ చేయలేకపోయాము. మీరు ఎక్కడ ఉన్నారు, ఎంత మందికి సహాయం కావాలి, నీరు ఎంత లోతుగా ఉంది మెసేజ్ చేయండి." },
  closed: { en: "The desk closed your report. If you still need help, write to us again.", hi: "कंट्रोल रूम ने आपकी रिपोर्ट बंद कर दी है। अगर अब भी मदद चाहिए तो फिर लिखें।", te: "కంట్రోల్ రూమ్ మీ రిపోర్ట్‌ను ముగించింది. ఇంకా సహాయం కావాలంటే మళ్లీ రాయండి." },
};
const real = { en: "If life is in danger, call 112.", hi: "जान को खतरा हो तो 112 पर कॉल करें।", te: "ప్రాణాపాయం ఉంటే 112 కు కాల్ చేయండి." };
const demo = {
  en: "This is a simulation. No real boat will come. In a real emergency, call 112.",
  hi: "यह केवल अभ्यास है। कोई असली नाव नहीं आएगी। असली आपातकाल में 112 पर कॉल करें।",
  te: "ఇది ప్రాక్టీస్ మాత్రమే. నిజమైన పడవ రాదు. నిజమైన అత్యవసరంలో 112 కు కాల్ చేయండి.",
};
// A public reply must not show where somebody is, or that their home is being emptied.
const open: Partial<Record<Line, Record<Lang, string>>> = {
  where: { en: "We saw your post, but not the place. Reply with the area or nearest landmark. Do not post phone numbers.", hi: "आपकी पोस्ट मिली, लेकिन जगह पता नहीं चली। इलाका या पास की पहचान वाली जगह लिखें। फ़ोन नंबर न लिखें।", te: "మీ పోస్ట్ చూశాము, కానీ స్థలం తెలియలేదు. ప్రాంతం లేదా దగ్గరలోని గుర్తు రాయండి. ఫోన్ నంబర్లు పెట్టకండి." },
  got: { en: "Your post reached the rescue desk.", hi: "आपकी पोस्ट कंट्रोल रूम तक पहुँच गई है।", te: "మీ పోస్ట్ కంట్రోల్ రూమ్‌కు చేరింది." },
};
open.closer = open.got;

export function say(line: Line, lang: Lang, facts: { place?: string; crew?: string; demo?: boolean; then?: Line; open?: boolean }): string | null {
  if (facts.open && !["where", "closer", "got", "person"].includes(line)) return null;
  if (line === "tips") return lines.tips[lang]; // the message before it already says to call 112
  const text = ((facts.open && open[line]) || lines[line])[lang].replace("{place}", facts.place || "…").replace("{crew}", facts.crew || "…");
  return [text, facts.then && !facts.open && lines[facts.then][lang], (facts.demo ? demo : real)[lang]].filter(Boolean).join(facts.open ? " " : "\n\n");
}
