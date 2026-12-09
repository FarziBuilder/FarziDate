// The cities and search variations the plans are built from.
//
// This is the same content as SEARCH_VARIATIONS in src/App.jsx and Catalog.swift in the
// iPhone app. ios/Tools/check_parity.sh compares all three, so change them together.

export const CITIES = [
  { id: "bangalore", name: "Bangalore" },
  { id: "mumbai", name: "Mumbai" },
  { id: "delhi", name: "Delhi" },
];

export const VIBES = ["sundress", "finedine", "event"];

// The titles of the plans bundled with the iPhone app (ios/FarziDate/PreloadedPlans.json).
// The website gives its own plans other titles, so that a phone does not show the same
// title twice. After regenerating the bundled plans, add their titles here and leave the
// old ones in (phones keep old builds). ios/Tools/check_parity.sh says when one is missing.
export const APP_PLAN_TITLES = {
  bangalore: {
    sundress: ["Brunch, Blooms & Golden Hour", "Gardens, Heritage and Golden Hour"],
    finedine: ["Skyline Spirits and Spice", "Silk, Sake and Midnight Jazz"],
    event: ["Laughs and Lights in Indiranagar", "Farewell Under Whitefield Stage Lights"],
  },
  mumbai: {
    sundress: ["Bandra Sea Breeze & Sunsets", "Kala Ghoda to Gateway Golden Hour"],
    finedine: ["Skyline Sparkle: Worli to Lower Parel", "Harbour Lights and Old Bombay"],
    event: ["Laughs, Lyrics and Lower Parel", "Kala Ghoda to Carols Evening"],
  },
  delhi: {
    sundress: ["Tombs, Murals and Golden Light", "Lakeside Books and Golden Ruins"],
    finedine: ["Mughal Nights: Terraces and Tandoor", "Lutyens Lights and Lodhi Luxe"],
    event: ["Ghazals, Candlelight and Jazz Nights", "Biennale Evenings: Art, Lodhi and Stars"],
  },
};

export const VARIATIONS = {
  bangalore: {
    sundress: [
      { focus: "hidden gem cafés and bakeries", areas: "Indiranagar, Koramangala, Jayanagar", extra: "Aesthetic interiors, Instagram-worthy. Include a quiet park nearby." },
      { focus: "brunch spots and garden cafés", areas: "Whitefield, Sadashivanagar, Malleshwaram", extra: "Outdoor seating, courtyard gardens. Include heritage walks." },
      { focus: "specialty coffee and artisan bakeries", areas: "Church Street, MG Road, Ulsoor", extra: "Third-wave coffee, European patisseries, art bookstores. Include lakeside walks." },
      { focus: "pet-friendly cafés and nature trails", areas: "HSR Layout, Bannerghatta Road, JP Nagar", extra: "Themed cafés, nearby nature like Turahalli. Include sunset viewpoints." },
      { focus: "vintage-themed quirky cafés", areas: "Basavanagudi, Chamrajpet, Rajajinagar", extra: "Old Bangalore charm, heritage areas, Bull Temple area walks." },
      { focus: "lakeside cafés and scenic brunch", areas: "Ulsoor, Sankey Tank, Hebbal Lake", extra: "Cafés near water bodies, rooftop green views, botanical garden walks." },
    ],
    finedine: [
      { focus: "modern Indian fine dining and speakeasy bars", areas: "Lavelle Road, UB City, Vittal Mallya Road", extra: "Tasting menus, chef's table. Include rooftop bars and night drives." },
      { focus: "Asian fine dining and cocktail lounges", areas: "Indiranagar, MG Road, Residency Road", extra: "Japanese, Pan-Asian. Pair with jazz bars. Include scenic drive route." },
      { focus: "European fine dining and wine bars", areas: "Koramangala, Whitefield, Sadashivanagar", extra: "Italian, French cuisine. Include wine tasting venue and scenic drive." },
      { focus: "luxury hotel dining", areas: "ITC Gardenia, Leela Palace, Ritz Carlton", extra: "Private dining rooms, champagne bars. Include luxury drive experience." },
      { focus: "rooftop restaurants with views", areas: "World Trade Center, Brigade Gateway", extra: "High-rise panoramic dining. Include pre-dinner cocktails, Sankey Tank walk." },
    ],
    event: [
      { focus: "live music gigs and comedy shows", areas: "all Bangalore", extra: "Search BookMyShow, Insider.in, The Humming Tree, BFlat. Include food near venue." },
      { focus: "art exhibitions and theatre", areas: "all Bangalore", extra: "Search Ranga Shankara, Jagriti Theatre, 1 Shanthiroad. Include nearby dinner." },
      { focus: "pop-up markets and food festivals", areas: "all Bangalore", extra: "Weekend markets, food truck parks, pottery or painting workshops." },
      { focus: "workshops and creative experiences", areas: "all Bangalore", extra: "Couples pottery, wine tasting, cocktail making, cooking classes." },
      { focus: "standup comedy and open mics", areas: "all Bangalore", extra: "Standup shows, improv nights. Include craft beer spots and late-night eats." },
    ],
  },
  mumbai: {
    sundress: [
      { focus: "seaside cafés and brunch spots", areas: "Bandra, Khar, Carter Road", extra: "Ocean-view cafés, promenade walks, Bandstand sunset. Include bookshop or gallery." },
      { focus: "art district cafés and galleries", areas: "Colaba, Kala Ghoda, Fort", extra: "Heritage cafés, art galleries, NGMA, Colaba Causeway walks. Include Gateway views." },
      { focus: "garden cafés and quiet brunch", areas: "Juhu, Versova, Andheri West", extra: "Beach-side spots, bohemian cafés, Juhu beach walk. Include sunset viewpoint." },
      { focus: "South Bombay heritage cafés", areas: "Marine Drive, Churchgate, Nariman Point", extra: "Iconic Irani cafés, Leopold, Marine Drive walks. Include Oval Maidan area." },
      { focus: "hipster cafés and indie bookshops", areas: "Lower Parel, Worli, Mahalaxmi", extra: "Converted mill cafés, Mahalaxmi Racecourse area walks, Worli Sea Face sunset." },
      { focus: "quaint cafés and nature spots", areas: "Powai, Hiranandani, Aarey", extra: "Lakeside Powai cafés, Aarey nature trails, quiet brunch spots away from city chaos." },
    ],
    finedine: [
      { focus: "rooftop fine dining and cocktail bars", areas: "Lower Parel, Worli, BKC", extra: "High-rise restaurants with skyline views. Include pre-dinner drinks and Worli Sea Face drive." },
      { focus: "Colaba fine dining and speakeasies", areas: "Colaba, Taj area, Apollo Bunder", extra: "Taj Palace restaurants, hidden speakeasies. Include Gateway of India moonlit walk." },
      { focus: "coastal and seafood fine dining", areas: "Bandra, Juhu, Versova", extra: "Upscale seafood, Konkan cuisine. Include Bandra-Worli Sea Link night drive." },
      { focus: "international fine dining", areas: "BKC, Lower Parel, Kamala Mills", extra: "Japanese, Italian, French restaurants. Include wine bars and after-dinner Sea Link drive." },
      { focus: "luxury hotel dining experiences", areas: "Taj, Oberoi, Four Seasons, St Regis", extra: "Chef's table experiences, champagne bars. Include Marine Drive night drive." },
    ],
    event: [
      { focus: "live music and comedy shows", areas: "all Mumbai", extra: "Search BookMyShow, Insider.in, antiSOCIAL, Blue Tokai events. Include dinner nearby." },
      { focus: "art exhibitions and theatre", areas: "all Mumbai", extra: "Search Prithvi Theatre, NCPA, Jehangir Art Gallery. Include nearby restaurants." },
      { focus: "rooftop events and parties", areas: "all Mumbai", extra: "Rooftop screenings, sunset parties, pop-up dinners with city views." },
      { focus: "workshops and unique experiences", areas: "all Mumbai", extra: "Pottery, painting, wine tasting, sailing experiences in Mumbai harbour." },
      { focus: "standup comedy and improv", areas: "all Mumbai", extra: "Standup at Canvas Laugh Club, NCPA. Include craft cocktail bars nearby." },
    ],
  },
  delhi: {
    sundress: [
      { focus: "heritage cafés and garden walks", areas: "Lodhi Garden, Khan Market, Jor Bagh", extra: "Cafés near Lodhi Garden, art galleries, tree-lined Khan Market walks. Include Lodhi Art District." },
      { focus: "hipster cafés and bookshops", areas: "Hauz Khas Village, SDA Market, Green Park", extra: "Lakeside Hauz Khas cafés, indie bookshops, Deer Park walk. Include sunset at the ruins." },
      { focus: "old Delhi food walks and charm", areas: "Chandni Chowk, Jama Masjid, Daryaganj", extra: "Heritage food walks, old Delhi charm, Sunday book market. Include Raj Ghat garden walk." },
      { focus: "garden cafés and brunch spots", areas: "Mehrauli, Saket, Chhatarpur", extra: "Cafés near Qutub Minar, Garden of Five Senses walk, Sanjay Van nature trail." },
      { focus: "artistic cafés and cultural spaces", areas: "Connaught Place, Janpath, Mandi House", extra: "CP's inner circle cafés, National Gallery, Agrasen ki Baoli visit. Include CP walk." },
      { focus: "quiet brunch and nature escapes", areas: "Vasant Kunj, Sainik Farms, Chattarpur", extra: "Farm-to-table cafés, Asola Bhatti wildlife area, peaceful brunch spots away from crowds." },
    ],
    finedine: [
      { focus: "Mughlai fine dining and rooftop bars", areas: "Old Delhi, Daryaganj, Karol Bagh", extra: "Legendary Mughlai restaurants, rooftop terraces with Red Fort views. Include old Delhi night drive." },
      { focus: "modern Indian fine dining", areas: "Lodhi Road, Khan Market, Mehrauli", extra: "Progressive Indian restaurants, wine bars. Include Rashtrapati Bhavan illuminated drive." },
      { focus: "international fine dining and lounges", areas: "Connaught Place, Aerocity, Vasant Vihar", extra: "European, Japanese, Italian. Include cocktail lounges and India Gate night drive." },
      { focus: "luxury hotel dining", areas: "Taj, Oberoi, ITC Maurya, Leela", extra: "Bukhara, Dum Pukht-level dining. Include Rajpath/Kartavya Path moonlit drive." },
      { focus: "rooftop restaurants with heritage views", areas: "Mehrauli, Hauz Khas, Old Delhi", extra: "Dining overlooking Qutub Minar or Hauz Khas ruins. Include moonlit walk." },
    ],
    event: [
      { focus: "live music and Sufi nights", areas: "all Delhi", extra: "Search BookMyShow, Insider.in, Piano Man Jazz Club, Habitat Centre. Include dinner nearby." },
      { focus: "art exhibitions and theatre", areas: "all Delhi", extra: "Search India Habitat Centre, NSD, National Gallery, Bikaner House. Include nearby restaurants." },
      { focus: "pop-up markets and food festivals", areas: "all Delhi", extra: "Dilli Haat, weekend pop-ups, food truck festivals, Mehrauli heritage walks." },
      { focus: "comedy shows and cultural events", areas: "all Delhi", extra: "Standup at Canvas Laugh Club, poetry nights, open mics. Include CP bar crawl." },
      { focus: "workshops and offbeat experiences", areas: "all Delhi", extra: "Pottery in Andretta, Old Delhi walks, cocktail masterclass, heritage walks." },
    ],
  },
};
