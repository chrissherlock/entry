/**
 * Receipt OCR Parser & Ledger-Aware Categorizer
 *
 * Extracts:
 * - Merchant / Store ("where it is from") + merchant-level category suggestion
 * - Receipt Date (respecting user's regional DMY / MDY / YMD preference)
 * - Receipt / Invoice Number
 * - Itemized line items (itemName, quantity, unitPriceCents, lineTotalCents)
 * - Detected Receipt Total & discrepancy check against sum of items
 * - Best-fit Expense Account / Sub-Account per item using:
 *     1) User's own historical item/merchant categorizations in the active ledger
 *     2) Direct token overlap against the ledger's actual account names & paths
 *     3) Built-in grocery/diet/retail keyword taxonomy (preferring matching sub-accounts)
 *     4) Merchant-level fallback account
 */

const KNOWN_MERCHANTS = [
  // Australian & International Supermarkets / Groceries
  { name: 'Woolworths', patterns: [/\bwoolworths\b/i, /\bwoolies\b/i, /\bww\s+metro\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Coles', patterns: [/\bcoles\s+supermarket/i, /\bcoles\s+local\b/i, /\bcoles\s+express\b/i, /^\s*coles\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'ALDI', patterns: [/\baldi\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'IGA', patterns: [/\bsupa\s+iga\b/i, /\biga\b/i, /\bfriendly\s+grocer\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Costco', patterns: [/\bcostco\b/i], hints: ['grocer', 'supermarket', 'household'] },
  { name: 'Harris Farm Markets', patterns: [/\bharris\s+farm\b/i], hints: ['fruit', 'veg', 'produce', 'grocer'] },
  { name: 'FoodWorks', patterns: [/\bfoodworks\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Drakes', patterns: [/\bdrakes\s+supermarket/i, /\bdrakes\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Foodland', patterns: [/\bfoodland\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: "Trader Joe's", patterns: [/trader\s+joe'?s/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Whole Foods Market', patterns: [/whole\s+foods/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Walmart', patterns: [/\bwalmart\b/i, /\bwal-mart\b/i], hints: ['grocer', 'household', 'shopping'] },
  { name: 'Tesco', patterns: [/\btesco\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: "Sainsbury's", patterns: [/sainsbury'?s/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Waitrose', patterns: [/\bwaitrose\b/i], hints: ['grocer', 'supermarket', 'food'] },
  { name: 'Lidl', patterns: [/\blidl\b/i], hints: ['grocer', 'supermarket', 'food'] },

  // Hardware / Home / Department
  { name: 'Bunnings', patterns: [/\bbunnings\b/i], hints: ['hardware', 'home', 'maintenance', 'garden', 'household'] },
  { name: 'Mitre 10', patterns: [/\bmitre\s*10\b/i], hints: ['hardware', 'home', 'maintenance', 'garden'] },
  { name: 'Home Depot', patterns: [/home\s+depot/i], hints: ['hardware', 'home', 'maintenance'] },
  { name: 'IKEA', patterns: [/\bikea\b/i], hints: ['furniture', 'home', 'household'] },
  { name: 'Kmart', patterns: [/\bkmart\b/i], hints: ['household', 'home', 'clothing', 'shopping'] },
  { name: 'Big W', patterns: [/\bbig\s*w\b/i], hints: ['household', 'home', 'shopping'] },
  { name: 'Target', patterns: [/\btarget\b/i], hints: ['household', 'clothing', 'shopping'] },

  // Pharmacy / Health
  { name: 'Chemist Warehouse', patterns: [/chemist\s+warehouse/i], hints: ['pharmacy', 'medical', 'health', 'personal'] },
  { name: 'Priceline Pharmacy', patterns: [/\bpriceline\b/i], hints: ['pharmacy', 'health', 'personal', 'beauty'] },
  { name: 'TerryWhite Chemmart', patterns: [/terry\s*white/i, /\bchemmart\b/i], hints: ['pharmacy', 'medical', 'health'] },
  { name: 'Amcal', patterns: [/\bamcal\b/i], hints: ['pharmacy', 'medical', 'health'] },
  { name: 'CVS Pharmacy', patterns: [/\bcvs\b/i], hints: ['pharmacy', 'medical', 'health'] },
  { name: 'Walgreens', patterns: [/\bwalgreens\b/i], hints: ['pharmacy', 'medical', 'health'] },
  { name: 'Boots', patterns: [/\bboots\s+uk\b/i, /\bboots\s+pharmacy\b/i], hints: ['pharmacy', 'health', 'personal'] },

  // Fuel / Auto
  { name: 'Ampol', patterns: [/\bampol\b/i, /\beg\s+ampol\b/i], hints: ['fuel', 'petrol', 'auto', 'transport', 'car'] },
  { name: 'Caltex', patterns: [/\bcaltex\b/i], hints: ['fuel', 'petrol', 'auto', 'transport'] },
  { name: 'BP', patterns: [/\bbp\s+(?:connect|service|australia|oil)\b/i, /^\s*bp\b/i], hints: ['fuel', 'petrol', 'auto', 'transport'] },
  { name: 'Shell', patterns: [/\bshell\s+(?:coles|service|v-power|fuel)/i, /^\s*shell\b/i], hints: ['fuel', 'petrol', 'auto', 'transport'] },
  { name: '7-Eleven', patterns: [/7[\s-]?eleven/i], hints: ['fuel', 'convenience', 'petrol', 'snack'] },
  { name: 'United Petroleum', patterns: [/united\s+petroleum/i], hints: ['fuel', 'petrol', 'auto', 'transport'] },

  // Alcohol / Bottle Shops
  { name: "Dan Murphy's", patterns: [/dan\s+murphy'?s/i], hints: ['alcohol', 'liquor', 'wine', 'beer', 'beverage'] },
  { name: 'BWS', patterns: [/\bbws\b/i], hints: ['alcohol', 'liquor', 'wine', 'beer', 'beverage'] },
  { name: 'Liquorland', patterns: [/\bliquorland\b/i], hints: ['alcohol', 'liquor', 'wine', 'beer', 'beverage'] },
  { name: 'Vintage Cellars', patterns: [/vintage\s+cellars/i], hints: ['alcohol', 'liquor', 'wine'] },

  // Bakeries / Cafes / Dining / Takeaway
  { name: 'Bakers Delight', patterns: [/bakers\s+delight/i], hints: ['bakery', 'bread', 'grocer'] },
  { name: "McDonald's", patterns: [/mcdonald'?s/i, /\bmaccas\b/i], hints: ['dining', 'takeaway', 'fast food', 'restaurant', 'meals'] },
  { name: 'KFC', patterns: [/\bkfc\b/i], hints: ['dining', 'takeaway', 'fast food', 'restaurant', 'meals'] },
  { name: "Hungry Jack's", patterns: [/hungry\s+jack'?s/i], hints: ['dining', 'takeaway', 'fast food', 'meals'] },
  { name: 'Subway', patterns: [/\bsubway\b/i], hints: ['dining', 'takeaway', 'lunch', 'meals'] },
  { name: "Domino's", patterns: [/domino'?s/i], hints: ['dining', 'takeaway', 'pizza', 'meals'] },
  { name: 'Guzman y Gomez', patterns: [/guzman\s+y\s+gomez/i, /\bgyg\b/i], hints: ['dining', 'takeaway', 'restaurant', 'meals'] },
  { name: 'Starbucks', patterns: [/\bstarbucks\b/i], hints: ['coffee', 'cafe', 'dining', 'beverage'] },
  { name: 'Uber Eats', patterns: [/uber\s*eats/i], hints: ['dining', 'takeaway', 'delivery', 'meals'] },
  { name: 'DoorDash', patterns: [/doordash/i], hints: ['dining', 'takeaway', 'delivery', 'meals'] },

  // Tech / Office / Online / General
  { name: 'JB Hi-Fi', patterns: [/jb\s*hi[\s-]?fi/i], hints: ['electronics', 'tech', 'entertainment', 'shopping'] },
  { name: 'Officeworks', patterns: [/\bofficeworks\b/i], hints: ['office', 'stationery', 'tech', 'supplies'] },
  { name: 'Harvey Norman', patterns: [/harvey\s+norman/i], hints: ['electronics', 'home', 'furniture'] },
  { name: 'The Good Guys', patterns: [/the\s+good\s+guys/i], hints: ['electronics', 'appliances', 'home'] },
  { name: 'Apple', patterns: [/\bapple\s+(?:store|pty|retail|inc)\b/i], hints: ['electronics', 'tech', 'software'] },
  { name: 'Amazon', patterns: [/\bamazon(?:\.com(?:\.au)?)?\b/i], hints: ['shopping', 'household', 'electronics', 'office'] },
  { name: 'Uniqlo', patterns: [/\buniqlo\b/i], hints: ['clothing', 'apparel', 'fashion'] },
];

const MERCHANT_NAME_HINTS = [
  { regex: /\b(?:supermarket|grocer|grocery|mart|foodmarket)\b/i, hints: ['grocer', 'supermarket', 'food'] },
  { regex: /\b(?:greengrocer|fruit|veg|produce|market)\b/i, hints: ['fruit', 'veg', 'produce', 'grocer'] },
  { regex: /\b(?:butcher|meats?|poultry|seafood|fishmonger)\b/i, hints: ['meat', 'seafood', 'grocer'] },
  { regex: /\b(?:bakery|bakehouse|patisserie|bread|bagel)\b/i, hints: ['bakery', 'bread', 'grocer'] },
  { regex: /\b(?:cafe|coffee|espresso|roaster|barista|tea\s+house)\b/i, hints: ['coffee', 'cafe', 'dining', 'meals'] },
  { regex: /\b(?:restaurant|bistro|kitchen|grill|thai|sushi|pizza|burger|noodle|diner|eatery|tavern|pub|bar)\b/i, hints: ['dining', 'restaurant', 'meals', 'takeaway'] },
  { regex: /\b(?:pharmacy|chemist|apothecary|medical|clinic|dental|dentist|optom|physio|health)\b/i, hints: ['pharmacy', 'medical', 'health'] },
  { regex: /\b(?:petrol|fuel|service\s+station|servo|auto|tyre|tire|mechanic)\b/i, hints: ['fuel', 'petrol', 'auto', 'transport'] },
  { regex: /\b(?:hardware|timber|nursery|garden|plumbing|electrical)\b/i, hints: ['hardware', 'home', 'maintenance', 'garden'] },
  { regex: /\b(?:liquor|cellars|bottle\s*shop|winery|brewery)\b/i, hints: ['alcohol', 'liquor', 'beverage'] },
  { regex: /\b(?:vet|veterinary|pet\s+barn|pet\s+stock|pet\s+shop)\b/i, hints: ['pet', 'vet', 'animal'] },
  { regex: /\b(?:newsagency|stationery|bookshop|books)\b/i, hints: ['office', 'books', 'stationery'] },
];

const ITEM_TAXONOMY = [
  {
    id: 'fruit_veg',
    label: 'Fruit & Veg',
    keywords: [
      'apple', 'apples', 'pink lady', 'granny smith', 'fuji', 'banana', 'bananas', 'cavendish',
      'orange', 'oranges', 'mandarin', 'lemon', 'lime', 'grapefruit', 'berry', 'berries',
      'strawberry', 'strawberries', 'blueberry', 'blueberries', 'raspberry', 'raspberries',
      'blackberry', 'grape', 'grapes', 'pear', 'pears', 'peach', 'nectarine', 'plum', 'apricot',
      'mango', 'melon', 'watermelon', 'rockmelon', 'honeydew', 'kiwi', 'pineapple', 'cherry',
      'cherries', 'avocado', 'avocados', 'hass', 'tomato', 'tomatoes', 'truss', 'roma',
      'potato', 'potatoes', 'spud', 'onion', 'onions', 'shallot', 'spring onion', 'leek',
      'garlic', 'carrot', 'carrots', 'broccoli', 'broccolini', 'cauliflower', 'spinach',
      'rocket', 'arugula', 'lettuce', 'cos', 'iceberg', 'mesclun', 'salad', 'cucumber',
      'capsicum', 'bell pepper', 'chilli', 'chili', 'zucchini', 'courgette', 'mushroom',
      'mushrooms', 'celery', 'corn', 'sweetcorn', 'peas', 'snow peas', 'green beans',
      'cabbage', 'bok choy', 'pak choi', 'kale', 'silverbeet', 'chard', 'herb', 'herbs',
      'basil', 'coriander', 'cilantro', 'parsley', 'mint', 'rosemary', 'thyme', 'dill',
      'ginger', 'pumpkin', 'butternut', 'kent pumpkin', 'sweet potato', 'kumara', 'asparagus',
      'eggplant', 'aubergine', 'beetroot', 'radish', 'fennel', 'turnip', 'parsnip', 'brussels',
      'fruit', 'veg', 'veggie', 'veggies', 'vegetable', 'vegetables', 'produce', 'fresh cut',
    ],
    accountHints: ['fruit', 'veg', 'produce', 'fresh', 'grocer'],
  },
  {
    id: 'dairy',
    label: 'Dairy & Eggs',
    keywords: [
      'milk', 'full cream', 'skim milk', 'lite milk', 'a2 milk', 'oat milk', 'almond milk',
      'soy milk', 'lactose free', 'cheese', 'cheddar', 'tasty cheese', 'mozzarella', 'parmesan',
      'feta', 'fetta', 'brie', 'camembert', 'haloumi', 'halloumi', 'ricotta', 'cream cheese',
      'cottage cheese', 'yoghurt', 'yogurt', 'greek yoghurt', 'chobani', 'jalna', 'butter',
      'lurpak', 'western star', 'margarine', 'nuttelex', 'cream', 'thickened cream',
      'sour cream', 'custard', 'kefir', 'dairy', 'eggs', 'egg', 'free range', 'cage free',
    ],
    accountHints: ['dairy', 'milk', 'egg', 'grocer'],
  },
  {
    id: 'meat_seafood',
    label: 'Meat & Seafood',
    keywords: [
      'chicken', 'beef', 'pork', 'lamb', 'veal', 'turkey', 'duck', 'kangaroo', 'mince',
      'steak', 'scotch fillet', 'eye fillet', 'porterhouse', 'sirloin', 'rump', 't-bone',
      'sausage', 'sausages', 'snag', 'chipolata', 'bacon', 'ham', 'prosciutto', 'salami',
      'pepperoni', 'chorizo', 'kabana', 'pastrami', 'deli', 'roast', 'chop', 'chops', 'cutlet',
      'ribs', 'brisket', 'schnitzel', 'breast', 'thigh', 'drumstick', 'wings', 'tenderloin',
      'salmon', 'tassal', 'tuna', 'prawn', 'prawns', 'shrimp', 'fish', 'barramundi', 'snapper',
      'cod', 'hoki', 'whiting', 'basa', 'trout', 'calamari', 'squid', 'mussel', 'oyster',
      'scallop', 'seafood', 'meat', 'poultry', 'butcher', 'tofu', 'tempeh',
    ],
    accountHints: ['meat', 'poultry', 'seafood', 'fish', 'protein', 'butcher', 'deli', 'grocer'],
  },
  {
    id: 'bakery',
    label: 'Bakery & Bread',
    keywords: [
      'bread', 'sourdough', 'loaf', 'multigrain', 'wholemeal', 'rye', 'helga', 'abbott',
      'tip top', 'wonder white', 'baguette', 'ciabatta', 'focaccia', 'brioche', 'roll',
      'rolls', 'bun', 'buns', 'bagel', 'bagels', 'croissant', 'croissants', 'muffin',
      'english muffin', 'scone', 'danish', 'pastry', 'wrap', 'wraps', 'tortilla', 'pita',
      'naan', 'roti', 'flatbread', 'crumpet', 'crumpets', 'hot cross', 'bakery', 'turkish',
    ],
    accountHints: ['bakery', 'bread', 'baked', 'grocer'],
  },
  {
    id: 'sweets_snacks',
    label: 'Sweets & Snacks',
    keywords: [
      'chocolate', 'choc', 'cadbury', 'lindt', 'whittaker', 'kit kat', 'kitkat', 'mars',
      'snickers', 'twix', 'bounty', 'malteser', 'm&m', 'ferrero', 'toblerone', 'darrell lea',
      'lollies', 'lolly', 'candy', 'sweet', 'sweets', 'gummy', 'haribo', 'allens', 'skittles',
      'tim tam', 'timtam', 'arnott', 'biscuit', 'biscuits', 'cookie', 'cookies', 'oreo',
      'mint slice', 'monte carlo', 'shortbread', 'wafer', 'cake', 'cupcake', 'cheesecake',
      'donut', 'doughnut', 'brownie', 'slice', 'lamington', 'pavlova', 'tart', 'pudding',
      'ice cream', 'gelato', 'sorbet', 'magnum', 'cornetto', 'connoisseur', 'ben & jerry',
      'weiss', 'paddle pop', 'dessert', 'chips', 'crisps', 'smiths', 'red rock', 'kettle',
      'doritos', 'pringles', 'twisties', 'cheezels', 'burger rings', 'grain waves', 'popcorn',
      'pretzel', 'pretzels', 'crackers', 'shapes', 'jatz', 'rice crackers', 'corn chips',
      'snack', 'snacks', 'muesli bar', 'protein bar', 'confectionery', 'gum', 'mints',
      'mentos', 'marshmallow', 'caramel', 'fudge', 'licorice', 'liquorice', 'nutella',
    ],
    accountHints: ['sweet', 'snack', 'confection', 'treat', 'dessert', 'chocolate', 'junk', 'grocer'],
  },
  {
    id: 'beverages',
    label: 'Beverages',
    keywords: [
      'water', 'sparkling water', 'mineral water', 'mount franklin', 'san pellegrino',
      'soda', 'cola', 'coke', 'coca-cola', 'pepsi', 'sprite', 'fanta', 'solo', 'schweppes',
      'kirks', 'lemonade', 'ginger beer', 'tonic', 'juice', 'orange juice', 'apple juice',
      'nudie', 'daily juice', 'cordial', 'kombucha', 'remedy', 'iced tea', 'lipton', 'tea',
      'twinings', 't2', 'dilmah', 'coffee', 'espresso', 'coffee beans', 'nespresso', 'pods',
      'moccona', 'lavazza', 'vittoria', 'milo', 'hot chocolate', 'energy drink', 'red bull',
      'monster', 'v energy', 'gatorade', 'powerade', 'soft drink', 'drink', 'beverage',
    ],
    accountHints: ['beverage', 'drink', 'coffee', 'tea', 'grocer'],
  },
  {
    id: 'alcohol',
    label: 'Alcohol',
    keywords: [
      'wine', 'shiraz', 'cabernet', 'merlot', 'pinot', 'chardonnay', 'sauvignon', 'riesling',
      'rose wine', 'prosecco', 'champagne', 'sparkling brut', 'beer', 'lager', 'pale ale',
      'ipa', 'stout', 'pilsner', 'great northern', 'carlton', 'victoria bitter', 'asahi',
      'heineken', 'corona', 'peroni', 'cider', 'somersby', 'vodka', 'gin', 'whisky', 'whiskey',
      'scotch', 'bourbon', 'rum', 'tequila', 'brandy', 'liqueur', 'spirits', 'premix',
    ],
    accountHints: ['alcohol', 'liquor', 'wine', 'beer', 'drink', 'beverage', 'entertainment'],
  },
  {
    id: 'pantry',
    label: 'Pantry & Staples',
    keywords: [
      'pasta', 'spaghetti', 'penne', 'fusilli', 'macaroni', 'lasagne', 'gnocchi', 'noodle',
      'noodles', 'ramen', 'udon', 'rice', 'basmati', 'jasmine', 'arborio', 'quinoa', 'couscous',
      'oats', 'porridge', 'cereal', 'weet-bix', 'weetbix', 'corn flakes', 'muesli', 'granola',
      'flour', 'sugar', 'caster sugar', 'brown sugar', 'icing sugar', 'salt', 'pepper', 'oil',
      'olive oil', 'extra virgin', 'canola', 'sunflower oil', 'sesame oil', 'vinegar',
      'balsamic', 'sauce', 'soy sauce', 'fish sauce', 'oyster sauce', 'worcestershire',
      'tomato paste', 'passata', 'diced tomato', 'crushed tomato', 'ketchup', 'tomato sauce',
      'bbq sauce', 'mayo', 'mayonnaise', 'aioli', 'mustard', 'relish', 'chutney', 'pesto',
      'honey', 'maple syrup', 'jam', 'marmalade', 'vegemite', 'peanut butter', 'tahini',
      'soup', 'stock', 'broth', 'chickpea', 'chickpeas', 'lentil', 'lentils', 'kidney beans',
      'black beans', 'baked beans', 'canned', 'tinned', 'spice', 'paprika', 'cumin', 'turmeric',
      'cinnamon', 'curry paste', 'coconut milk', 'coconut cream', 'almonds', 'cashews',
      'walnuts', 'peanuts', 'pistachios', 'macadamia', 'mixed nuts', 'chia', 'flax', 'sesame',
      'sultana', 'raisin', 'dates', 'baking powder', 'bicarb', 'yeast', 'vanilla', 'cocoa',
      'pantry', 'gravy', 'olives', 'pickles', 'gherkins', 'capers', 'hummus', 'dip',
    ],
    accountHints: ['pantry', 'staple', 'dry', 'grain', 'baking', 'grocer'],
  },
  {
    id: 'frozen',
    label: 'Frozen',
    keywords: [
      'frozen', 'fries', 'wedges', 'hash brown', 'pizza', 'dumpling', 'dumplings', 'gyoza',
      'spring roll', 'dim sim', 'nugget', 'nuggets', 'fish finger', 'pie', 'sausage roll',
      'ready meal', 'lean cuisine', 'mccain', 'birds eye', 'steamed veg',
    ],
    accountHints: ['frozen', 'convenience', 'grocer'],
  },
  {
    id: 'household',
    label: 'Household & Cleaning',
    keywords: [
      'detergent', 'dishwash', 'dishwashing', 'finish', 'fairy', 'morning fresh', 'laundry',
      'omo', 'cold power', 'fabric softener', 'bleach', 'domestos', 'spray', 'wipe', 'wipes',
      'pine o cleen', 'dettol', 'cleaner', 'sponge', 'scourer', 'chux', 'paper towel',
      'toilet paper', 'quilton', 'sorbent', 'kleenex', 'tissue', 'tissues', 'foil', 'alfoil',
      'baking paper', 'cling wrap', 'zip lock', 'ziplock', 'snap lock', 'bin liner',
      'garbage bag', 'glad', 'batteries', 'duracell', 'energizer', 'lightbulb', 'globe',
      'candle', 'matches', 'air freshener', 'glade', 'mortein', 'insect', 'mop', 'broom',
      'bucket', 'peg', 'coat hanger', 'shopping bag', 'reusable bag', 'paper bag',
    ],
    accountHints: ['household', 'cleaning', 'home', 'supplies', 'domestic', 'grocer'],
  },
  {
    id: 'personal_care',
    label: 'Personal Care & Health',
    keywords: [
      'shampoo', 'conditioner', 'soap', 'body wash', 'hand wash', 'palmolive', 'dove',
      'toothpaste', 'colgate', 'sensodyne', 'oral-b', 'toothbrush', 'floss', 'mouthwash',
      'listerine', 'deodorant', 'rexona', 'nivea', 'sunscreen', 'moisturiser', 'moisturizer',
      'lotion', 'cetaphil', 'cerave', 'razor', 'gillette', 'shave', 'sanitiser', 'sanitizer',
      'bandaid', 'band-aid', 'elastoplast', 'panadol', 'nurofen', 'ibuprofen', 'paracetamol',
      'aspirin', 'antihistamine', 'zyrtec', 'telfast', 'claratyne', 'lozenge', 'strepsils',
      'vitamin', 'supplement', 'magnesium', 'fish oil', 'probiotic', 'medicine', 'prescription',
      'script', 'lip balm', 'paw paw', 'tampon', 'pad', 'liner', 'nappy', 'nappies', 'huggies',
      'baby wipes', 'cosmetic', 'mascara', 'foundation', 'cleanser', 'serum',
    ],
    accountHints: ['personal', 'toiletries', 'health', 'medical', 'pharmacy', 'hygiene', 'beauty'],
  },
  {
    id: 'pet',
    label: 'Pet Supplies',
    keywords: [
      'dog food', 'cat food', 'pet food', 'kibble', 'cat litter', 'kitty litter', 'whiskas',
      'dine', 'felix', 'fancy feast', 'pedigree', 'optimum', 'advance', 'royal canin',
      'schmackos', 'greenies', 'flea', 'wormer', 'pet treat', 'dog treat', 'cat treat',
    ],
    accountHints: ['pet', 'dog', 'cat', 'animal', 'vet'],
  },
  {
    id: 'dining',
    label: 'Dining & Takeaway',
    keywords: [
      'flat white', 'latte', 'cappuccino', 'long black', 'short black', 'piccolo', 'mocha',
      'chai latte', 'macchiato', 'matcha', 'babycino', 'iced latte', 'cold brew', 'burger',
      'cheeseburger', 'whopper', 'big mac', 'mcchicken', 'zinger', 'sushi', 'pad thai',
      'laksa', 'pho', 'fried rice', 'kebab', 'burrito', 'taco', 'nachos', 'sandwich',
      'toastie', 'panini', 'smoothie', 'milkshake', 'breakfast', 'brunch', 'lunch', 'dinner',
      'combo', 'meal deal', 'delivery fee', 'service fee',
    ],
    accountHints: ['dining', 'cafe', 'coffee', 'restaurant', 'takeaway', 'eat', 'meal', 'food'],
  },
  {
    id: 'fuel',
    label: 'Fuel & Auto',
    keywords: [
      'unleaded', 'e10', 'u91', 'u95', 'u98', 'ulp', 'pulp', 'diesel', 'adblue', 'lpg',
      'petrol', 'fuel', 'v-power', 'vortex', 'bp ultimate', 'car wash', 'engine oil',
      'coolant', 'wiper blade',
    ],
    accountHints: ['fuel', 'petrol', 'auto', 'car', 'transport', 'vehicle'],
  },
  {
    id: 'hardware',
    label: 'Hardware & Garden',
    keywords: [
      'screw', 'screws', 'nail', 'nails', 'bolt', 'washer', 'timber', 'pine', 'plywood',
      'paint', 'dulux', 'taubmans', 'primer', 'roller', 'paintbrush', 'masking tape',
      'duct tape', 'gaffer', 'super glue', 'silicone', 'caulk', 'gap filler', 'sandpaper',
      'drill', 'drill bit', 'hammer', 'wrench', 'plier', 'screwdriver', 'hose', 'sprinkler',
      'potting mix', 'compost', 'mulch', 'fertiliser', 'fertilizer', 'seasol', 'plant',
      'seedling', 'extension lead', 'powerboard', 'padlock', 'WD-40', 'wd40',
    ],
    accountHints: ['hardware', 'maintenance', 'repair', 'garden', 'home', 'diy', 'tools'],
  },
  {
    id: 'office_tech',
    label: 'Office & Tech',
    keywords: [
      'a4 paper', 'copy paper', 'pen', 'pens', 'pencil', 'highlighter', 'marker', 'sharpie',
      'notebook', 'diary', 'folder', 'binder', 'envelope', 'sticky note', 'post-it', 'stapler',
      'ink cartridge', 'toner', 'usb', 'hdmi', 'charger', 'adapter', 'keyboard', 'mouse',
      'headphone', 'earbud', 'cable', 'ssd', 'hard drive', 'printer', 'stationery',
    ],
    accountHints: ['office', 'stationery', 'tech', 'electronics', 'computer', 'software'],
  },
  {
    id: 'clothing',
    label: 'Clothing',
    keywords: [
      'shirt', 't-shirt', 'tshirt', 'tee', 'polo', 'jeans', 'pants', 'trousers', 'chinos',
      'shorts', 'leggings', 'dress', 'skirt', 'jacket', 'coat', 'hoodie', 'jumper', 'sweater',
      'cardigan', 'socks', 'underwear', 'boxers', 'briefs', 'bra', 'pyjamas', 'shoes',
      'sneakers', 'runners', 'boots', 'sandals', 'thongs', 'hat', 'cap', 'beanie', 'belt',
    ],
    accountHints: ['cloth', 'apparel', 'fashion', 'shoes', 'wardrobe', 'shopping'],
  },
];

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'pack', 'pkt', 'each', 'ea', 'kg', 'g', 'gm', 'ml', 'l',
  'lt', 'ltr', 'oz', 'lb', 'qty', 'size', 'fresh', 'organic', 'homebrand', 'essentials',
  'woolworths', 'coles', 'aldi', 'iga', 'select', 'finest', 'value', 'original', 'classic',
  'regular', 'large', 'small', 'medium', 'mini', 'jumbo', 'family', 'extra', 'super', 'natural',
  'australian', 'aust', 'aus', 'qld', 'nsw', 'vic', 'sa', 'wa', 'tas', 'nt', 'act', 'no',
]);

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9&\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(/[\s/&'-]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function toTitleCaseIfAllCaps(text) {
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length < 3) return text;
  const upperCount = (letters.match(/[A-Z]/g) || []).length;
  if (upperCount / letters.length < 0.85) return text;

  const preserveAcronyms = new Set(['IGA', 'ALDI', 'KFC', 'BWS', 'BP', 'JB', 'BBQ', 'DIY', 'GST', 'ABN', 'USB', 'LED', 'A4', 'U91', 'U95', 'U98', 'E10', 'LPG', 'ULP', 'PULP', 'IPA', 'XL', 'XXL', 'CBD']);
  return text
    .split(/\s+/)
    .map((word) => {
      const clean = word.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (preserveAcronyms.has(clean)) return word.toUpperCase();
      if (/^\d+(?:\.\d+)?l$/i.test(word)) return word.toUpperCase();
      if (/^\d+(?:\.\d+)?(?:g|kg|ml|pk|cm|mm|m)$/i.test(word)) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

function parsePriceStringToCents(raw) {
  if (!raw) return null;
  let str = String(raw).trim();
  let negative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    negative = true;
    str = str.slice(1, -1).trim();
  }
  if (str.endsWith('-')) {
    negative = true;
    str = str.slice(0, -1).trim();
  }
  if (str.startsWith('-')) {
    negative = true;
    str = str.slice(1).trim();
  }
  str = str.replace(/^(?:AUD|USD|NZD|GBP|EUR|A\$|US\$|NZ\$|\$|£|€)\s*/i, '');
  if (str.startsWith('-')) {
    negative = true;
    str = str.slice(1).trim();
  }
  str = str.replace(/,/g, '');
  if (!/^\d+\.\d{2}$/.test(str)) return null;
  const cents = Math.round(Number(str) * 100);
  if (!Number.isSafeInteger(cents) || cents > 100_000_000) return null;
  return negative ? -cents : cents;
}

function isValidYmd(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1990 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function formatIsoDate(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function normalizeYear(rawYear) {
  const n = Number(rawYear);
  if (String(rawYear).length === 2) {
    return n <= 69 ? 2000 + n : 1900 + n;
  }
  return n;
}

/**
 * Extract the most likely receipt transaction date (ISO YYYY-MM-DD).
 */
export function extractReceiptDate(lines, { dateFormat = 'DMY' } = {}) {
  const pref = String(dateFormat || 'DMY').toUpperCase();
  const candidates = [];

  const expiryGuard = /\b(?:exp|expiry|expires|best\s+before|use\s+by|valid\s+thru|dob|due\s+date)\b/i;
  const positiveHint = /\b(?:date|issued|invoice\s+date|trans|time|tax\s+invoice)\b|\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/i;

  lines.forEach((line, lineIdx) => {
    const text = String(line || '');
    if (!text) return;
    if (expiryGuard.test(text) && !/\bdate\b/i.test(text)) return;

    const lineBonus =
      (positiveHint.test(text) ? 30 : 0) +
      (lineIdx < 12 ? 10 : 0) +
      (lineIdx >= lines.length - 8 ? 5 : 0);

    // 1. ISO YYYY-MM-DD or YYYY/MM/DD
    for (const m of text.matchAll(/\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (isValidYmd(y, mo, d)) {
        candidates.push({
          iso: formatIsoDate(y, mo, d),
          raw: m[0],
          score: 95 + lineBonus,
          lineIdx,
        });
      }
    }

    // 2. Written month: "29 Nov 2026", "29-Nov-26", "29 November 2026"
    for (const m of text.matchAll(
      /\b(\d{1,2})(?:st|nd|rd|th)?[\s,/-]+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s,/-]+(\d{2,4})\b/gi
    )) {
      const d = Number(m[1]);
      const mo = MONTH_MAP[m[2].toLowerCase()];
      const y = normalizeYear(m[3]);
      if (isValidYmd(y, mo, d)) {
        candidates.push({
          iso: formatIsoDate(y, mo, d),
          raw: m[0],
          score: 92 + lineBonus,
          lineIdx,
        });
      }
    }

    // 3. Written month US style: "Nov 29, 2026" / "November 29 2026"
    for (const m of text.matchAll(
      /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s.-]+(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{2,4})\b/gi
    )) {
      const mo = MONTH_MAP[m[1].toLowerCase()];
      const d = Number(m[2]);
      const y = normalizeYear(m[3]);
      if (isValidYmd(y, mo, d)) {
        candidates.push({
          iso: formatIsoDate(y, mo, d),
          raw: m[0],
          score: 92 + lineBonus,
          lineIdx,
        });
      }
    }

    // 4. Numeric DD/MM/YYYY, MM/DD/YYYY, DD-MM-YY, DD.MM.YYYY
    for (const m of text.matchAll(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?!\d)/g)) {
      const p1 = Number(m[1]);
      const p2 = Number(m[2]);
      const y = normalizeYear(m[3]);
      if (y < 1990 || y > 2099) continue;

      let day;
      let month;
      let clarityBonus = 0;

      if (p1 > 12 && p2 <= 12) {
        day = p1;
        month = p2;
        clarityBonus = 8;
      } else if (p2 > 12 && p1 <= 12) {
        month = p1;
        day = p2;
        clarityBonus = 8;
      } else if (pref.startsWith('MDY')) {
        month = p1;
        day = p2;
      } else {
        // Default DMY (also used for YMD fallback on slash dates)
        day = p1;
        month = p2;
      }

      if (isValidYmd(y, month, day)) {
        candidates.push({
          iso: formatIsoDate(y, month, day),
          raw: m[0],
          score: 80 + clarityBonus + (m[3].length === 4 ? 5 : 0) + lineBonus,
          lineIdx,
        });
      }
    }
  });

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.score - a.score || a.lineIdx - b.lineIdx);
  return {
    date: candidates[0].iso,
    raw: candidates[0].raw,
    confidence: Math.min(0.99, Number((candidates[0].score / 135).toFixed(2))),
  };
}

/**
 * Extract receipt / invoice / docket reference number if present.
 */
export function extractReceiptNumber(lines) {
  const patterns = [
    /\b(?:tax\s+)?invoice\s*(?:no\.?|num(?:ber)?|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,24})\b/i,
    /\breceipt\s*(?:no\.?|num(?:ber)?|#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,24})\b/i,
    /\b(?:docket|order|trans(?:action)?|ref(?:erence)?)\s*(?:no\.?|num(?:ber)?|#)?\s*[:#]\s*([A-Z0-9][A-Z0-9/_-]{2,24})\b/i,
    /\b(?:inv|rcpt)\s*[#:]\s*([A-Z0-9][A-Z0-9/_-]{2,24})\b/i,
  ];
  const rejectWords = new Set(['TAX', 'ABN', 'ACN', 'GST', 'DATE', 'TIME', 'TOTAL', 'COPY', 'CASH', 'CARD', 'EFTPOS', 'STORE']);

  for (const line of lines) {
    for (const pat of patterns) {
      const m = String(line || '').match(pat);
      if (m && m[1]) {
        const val = m[1].replace(/[.,;]+$/, '');
        if (rejectWords.has(val.toUpperCase())) continue;
        // Skip values that look like pure dates (e.g. 29/11/2026)
        if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(val)) continue;
        if (/\d/.test(val)) {
          return val;
        }
      }
    }
  }
  return '';
}

const NON_MERCHANT_LINE =
  /^(?:tax\s+invoice|receipt|customer\s+copy|merchant\s+copy|duplicate|welcome(?:\s+to)?|abn\b|acn\b|gst\b|ph(?:one)?\b|tel\b|fax\b|www\.|https?:|store\s*#|pos\s*#|reg(?:ister)?\s*#|cashier|served\s+by|operator|date\b|time\b|item|description|qty|price|total|subtotal)/i;

const ADDRESS_LIKE_LINE =
  /\b(?:st|street|rd|road|ave|avenue|hwy|highway|blvd|boulevard|dr|drive|pl|place|crt|court|pde|parade|cres|crescent|ln|lane|tce|terrace|way|mall|plaza|centre|center|shop\s+\d|level\s+\d|suite\s+\d|unit\s+\d)\b|\b(?:nsw|vic|qld|sa|wa|tas|nt|act)\s+\d{4}\b|\b\d{5}(?:-\d{4})?\b/i;

/**
 * Extract merchant / store name and category hints from header lines.
 */
export function extractMerchant(lines) {
  const topLines = lines.slice(0, 10);
  const topJoined = topLines.join('\n');

  // 1. Check known merchants in the top header first, then full receipt
  for (const entry of KNOWN_MERCHANTS) {
    if (entry.patterns.some((p) => p.test(topJoined))) {
      return {
        name: entry.name,
        categoryHints: [...entry.hints],
        confidence: 0.95,
        source: 'known-merchant',
      };
    }
  }

  const allJoined = lines.join('\n');
  for (const entry of KNOWN_MERCHANTS) {
    if (entry.patterns.some((p) => p.test(allJoined))) {
      return {
        name: entry.name,
        categoryHints: [...entry.hints],
        confidence: 0.85,
        source: 'known-merchant-body',
      };
    }
  }

  // 2. Heuristic header line extraction for local/independent stores
  for (let i = 0; i < Math.min(8, lines.length); i += 1) {
    let candidate = String(lines[i] || '').trim();
    if (!candidate) continue;

    // Strip leading "WELCOME TO " if present on a merchant banner
    candidate = candidate.replace(/^welcome\s+to\s+/i, '').trim();

    if (candidate.length < 2 || candidate.length > 65) continue;
    if (NON_MERCHANT_LINE.test(candidate)) continue;
    if (ADDRESS_LIKE_LINE.test(candidate)) continue;
    // Skip lines that end with a dollar price (that's already an item or total)
    if (/(?:\$|£|€)?\d+\.\d{2}\s*[*#A-Z]?$/.test(candidate)) continue;
    // Skip lines dominated by digits / phone numbers / dates
    const alphaCount = (candidate.match(/[A-Za-z]/g) || []).length;
    const digitCount = (candidate.match(/\d/g) || []).length;
    if (alphaCount < 3 || digitCount > alphaCount) continue;

    // Clean corporate suffixes and store numbers
    let cleaned = candidate
      .replace(/\b(?:pty\.?\s*ltd\.?|limited|ltd\.?|inc\.?|llc|abn\s*[\d\s]+)$/i, '')
      .replace(/\s+#\d+$/, '')
      .replace(/^[*=\-~_\s]+|[*=\-~_\s]+$/g, '')
      .trim();

    if (cleaned.length < 2) continue;
    cleaned = toTitleCaseIfAllCaps(cleaned);

    const hints = [];
    for (const h of MERCHANT_NAME_HINTS) {
      if (h.regex.test(cleaned)) {
        hints.push(...h.hints);
      }
    }

    return {
      name: cleaned,
      categoryHints: [...new Set(hints)],
      confidence: i <= 2 ? 0.78 : 0.62,
      source: 'header-heuristic',
    };
  }

  return {
    name: '',
    categoryHints: [],
    confidence: 0,
    source: 'none',
  };
}

const GRAND_TOTAL_LINE =
  /^(?:grand\s+total|total(?:\s+(?:aud|usd|nzd|gbp|eur|due|payable|to\s+pay|incl?\.?\s*gst|inc\.?\s*tax|amount|sale))?|amount\s+due|balance\s+due|to\s+pay|net\s+total|sale\s+total|eft\s+total)(?:\s*:)?$/i;

const SUBTOTAL_OR_SUMMARY_LINE =
  /\b(?:sub[\s-]?total|subtotal|total\s+items|items?\s+sold|total\s+savings?|you\s+saved|total\s+discount|gst\s+incl|includes?\s+gst|tax\s+total|total\s+tax|taxable|gst\s*10%|gst\s+amount|sales\s+tax|vat\b|eftpos|visa|mastercard|amex|debit\s+card|credit\s+card|apple\s+pay|google\s+pay|paywave|paypass|contactless|cash\s+tendered|tendered|change\s+due|^change\b|^cash\b|^eft\b|card\s+payment|balance\b|approved|auth\s*code|aid\s*:|terminal|merchant\s+id|everyday\s+rewards|flybuys|points\s+earned|loyalty|rounding\s+saved|tax\s+summary)\b/i;

const FOOTER_BOUNDARY_LINE =
  /\b(?:eftpos|visa\s+debit|visa\s+credit|mastercard|amex|cash\s+tendered|change\s+due|card\s+number|approved|auth\s+code|terminal\s+id|thank\s+you\s+for\s+shopping|everyday\s+rewards|flybuys|tax\s+summary|gst\s+included\s+in\s+total|total\s+savings|you\s+saved|savings\s+summary)\b/i;

const HEADER_SKIP_LINE =
  /^(?:tax\s+invoice|receipt|abn\b|acn\b|ph(?:one)?\b|tel\b|store\b|cashier|operator|register|pos\b|date\b|time\b|qty\s+item|item\s+qty|description\s+.*(?:price|amount|total)|[-=_*]{4,})$/i;

const DISCOUNT_ITEM_KEYWORDS =
  /\b(?:discount|saving|savings|special|markdown|promo|promotion|coupon|voucher|multibuy|multi-buy|member\s+save|member\s+price|offer|rebate|price\s+drop|rounding)\b/i;

// Price at end of line: optional sign/currency, digits.dd, optional trailing sign/paren/tax flag
const TRAILING_PRICE_RE =
  /^(.*?)\s+(\(?[-+]?(?:(?:AUD|USD|NZD|GBP|EUR|A\$|US\$|NZ\$|\$|£|€)\s*)?[-+]?\d{1,3}(?:,\d{3})*\.\d{2}-?\)?)(?:\s*(?:[*#%$]|GST|TAX|FRE|FREE|INC|EX|[GTFNAEBDSX]))?\s*$/i;

// Separate quantity / weight line: e.g. "1.250 kg @ $4.00/kg   5.00" or "2 @ $3.50   7.00" or "3 x $2.00"
const QTY_DETAIL_WITH_PRICE_RE =
  /^(?:qty\s*)?(\d+(?:\.\d{1,3})?)\s*(kg|g|l|ml|ea|each|pk|x|×)?\s*(?:@|at|x|×)\s*(?:A\$|\$|£|€)?(\d+(?:\.\d{1,2})?)(?:\s*\/\s*(?:kg|g|l|ea|each|unit))?(?:\s+(?:A\$|\$|£|€)?(\d{1,3}(?:,\d{3})*\.\d{2})(?:\s*(?:[*#]|GST|TAX|FRE|[GTFNAE]))?)?\s*$/i;

// Inline quantity prefix: "2 x Flat White" or "3x Croissant"
const INLINE_QTY_PREFIX_RE = /^(\d{1,3})\s*(?:x|×|@)\s+(.+)$/i;

// Inline quantity suffix before price: "Milk 2L   2 @ 3.40" or "Apples 1.25kg @ 4.00/kg"
const INLINE_QTY_SUFFIX_RE =
  /^(.+?)\s+(\d+(?:\.\d{1,3})?)\s*(kg|g|l|ml|ea)?\s*(?:@|at|x|×)\s*(?:A\$|\$|£|€)?(\d+(?:\.\d{1,2})?)(?:\s*\/\s*(?:kg|g|l|ea))?$/i;

function cleanItemName(raw) {
  let name = String(raw || '').trim();
  // Strip leading barcode / SKU codes (6+ digits) or item index "01 "
  name = name.replace(/^\d{6,14}\s+/, '');
  // Strip trailing dot leaders / dashes / stray markers
  name = name.replace(/[\s._:-]+$/, '').replace(/^[*#%•·\s-]+/, '').trim();
  // Collapse internal excess whitespace
  name = name.replace(/\s+/g, ' ');
  return toTitleCaseIfAllCaps(name);
}

/**
 * Extract itemized line items and detected grand total from OCR rows.
 */
export function extractLineItemsAndTotal(lines) {
  const items = [];
  let detectedTotalCents = null;
  let detectedSubtotalCents = null;
  let pendingItemName = null;
  let reachedFooter = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = String(lines[i] || '').trim();
    if (!line) continue;

    // 1. Check for Grand Total / Subtotal lines (even after footer starts)
    const trailingMatch = line.match(TRAILING_PRICE_RE);
    const leftText = trailingMatch ? trailingMatch[1].trim() : line;
    const priceCents = trailingMatch ? parsePriceStringToCents(trailingMatch[2]) : null;

    if (priceCents !== null && GRAND_TOTAL_LINE.test(leftText) && !/sub[\s-]?total/i.test(leftText)) {
      if (priceCents > 0) {
        detectedTotalCents = priceCents;
      }
      pendingItemName = null;
      // Grand total usually marks the end of line items
      reachedFooter = true;
      continue;
    }

    if (priceCents !== null && /\bsub[\s-]?total\b|\bsubtotal\b/i.test(leftText)) {
      if (priceCents > 0) detectedSubtotalCents = priceCents;
      pendingItemName = null;
      continue;
    }

    if (reachedFooter) {
      // Still scan for grand total if an EFTPOS / Total line appears slightly lower
      continue;
    }

    if (FOOTER_BOUNDARY_LINE.test(line)) {
      pendingItemName = null;
      reachedFooter = true;
      continue;
    }

    if (HEADER_SKIP_LINE.test(line)) {
      pendingItemName = null;
      continue;
    }

    // 2. Check for weight/quantity detail line belonging to either pendingItemName or previous item
    const qtyDetail = line.match(QTY_DETAIL_WITH_PRICE_RE);
    if (qtyDetail) {
      const qtyNum = Number(qtyDetail[1]);
      const unitLabel = (qtyDetail[2] || '').toLowerCase();
      const unitPriceCents = Math.round(Number(qtyDetail[3]) * 100);
      const explicitLineTotalCents = qtyDetail[4] ? parsePriceStringToCents(qtyDetail[4]) : null;

      if (pendingItemName && explicitLineTotalCents !== null && explicitLineTotalCents !== 0) {
        const computed = Math.round(qtyNum * unitPriceCents);
        const exactMatch = Math.abs(computed - explicitLineTotalCents) <= 1 && qtyNum > 0;
        const unitSuffix =
          unitLabel && unitLabel !== 'x' && unitLabel !== '×' && unitLabel !== 'ea' && unitLabel !== 'each'
            ? ` (${qtyNum} ${unitLabel})`
            : '';

        if (exactMatch && computed === explicitLineTotalCents) {
          items.push({
            itemName: cleanItemName(pendingItemName) + unitSuffix,
            quantity: qtyNum,
            unitPriceCents,
            lineTotalCents: explicitLineTotalCents,
            rawLine: `${pendingItemName} | ${line}`,
          });
        } else {
          items.push({
            itemName: cleanItemName(pendingItemName) + unitSuffix,
            quantity: 1,
            unitPriceCents: explicitLineTotalCents,
            lineTotalCents: explicitLineTotalCents,
            rawLine: `${pendingItemName} | ${line}`,
          });
        }
        pendingItemName = null;
        continue;
      }

      // If previous item already had a total price and this sub-line only explains "2 @ $3.50"
      if (!pendingItemName && explicitLineTotalCents === null && items.length > 0 && qtyNum > 0) {
        const prev = items[items.length - 1];
        if (Math.round(qtyNum * unitPriceCents) === prev.lineTotalCents) {
          prev.quantity = qtyNum;
          prev.unitPriceCents = unitPriceCents;
          prev.rawLine = `${prev.rawLine} | ${line}`;
          continue;
        }
      }
    }

    // 3. Summary / tax / payment lines with prices should NOT become items
    if (priceCents !== null && SUBTOTAL_OR_SUMMARY_LINE.test(leftText)) {
      pendingItemName = null;
      continue;
    }

    // 4. Standard priced line item
    if (trailingMatch && priceCents !== null && priceCents !== 0) {
      let rawName = leftText;
      // Ignore lines where left side has no letters (e.g. standalone price or barcode + total)
      if (!/[A-Za-z]{2,}/.test(rawName)) {
        // Unless we had a pending item name on the line right above!
        if (pendingItemName && !SUBTOTAL_OR_SUMMARY_LINE.test(pendingItemName)) {
          rawName = pendingItemName;
          pendingItemName = null;
        } else {
          pendingItemName = null;
          continue;
        }
      } else {
        pendingItemName = null;
      }

      // Skip obvious non-item lines like "ABN 88 000 014 675" or "Ph: 02 9999 8888"
      if (/^(?:abn|acn|tel|ph|fax|card|eftpos|visa|mastercard|gst|tax|change|cash|total|subtotal)\b/i.test(rawName)) {
        continue;
      }

      let finalTotalCents = priceCents;
      if (finalTotalCents > 0 && DISCOUNT_ITEM_KEYWORDS.test(rawName) && !/\bspecial\s+(?:fried|coffee|burger|pizza|blend|milk)\b/i.test(rawName)) {
        // Explicit discount / saving line with positive printed amount -> negate so sum matches total
        if (/\b(?:discount|saving|savings|markdown|promo|coupon|voucher|multibuy|multi-buy|member\s+save|rebate)\b/i.test(rawName)) {
          finalTotalCents = -finalTotalCents;
        }
      }

      let quantity = 1;
      let unitPriceCents = finalTotalCents;

      // Check inline suffix: "Apples 2 @ 3.50"
      const suffixQty = rawName.match(INLINE_QTY_SUFFIX_RE);
      if (suffixQty) {
        const candidateName = suffixQty[1].trim();
        const q = Number(suffixQty[2]);
        const unitLabel = (suffixQty[3] || '').toLowerCase();
        const up = Math.round(Number(suffixQty[4]) * 100);
        if (q > 0 && Math.round(q * up) === Math.abs(finalTotalCents)) {
          rawName =
            unitLabel && unitLabel !== 'ea'
              ? `${candidateName} (${q} ${unitLabel})`
              : candidateName;
          quantity = q;
          unitPriceCents = finalTotalCents < 0 ? -up : up;
        }
      } else {
        // Check inline prefix: "2 x Flat White"
        const prefixQty = rawName.match(INLINE_QTY_PREFIX_RE);
        if (prefixQty) {
          const q = Number(prefixQty[1]);
          const rest = prefixQty[2].trim();
          if (q > 1 && q <= 99 && finalTotalCents % q === 0 && /[A-Za-z]{2,}/.test(rest)) {
            rawName = rest;
            quantity = q;
            unitPriceCents = finalTotalCents / q;
          }
        }
      }

      const cleanedName = cleanItemName(rawName);
      if (cleanedName.length >= 2) {
        items.push({
          itemName: cleanedName,
          quantity,
          unitPriceCents,
          lineTotalCents: finalTotalCents,
          rawLine: line,
        });
      }
      continue;
    }

    // 5. Line with NO price — could be a pending item name for a weight/qty line below (e.g. "BANANAS CAVENDISH")
    if (
      i >= 1 &&
      /[A-Za-z]{3,}/.test(line) &&
      !NON_MERCHANT_LINE.test(line) &&
      !ADDRESS_LIKE_LINE.test(line) &&
      !SUBTOTAL_OR_SUMMARY_LINE.test(line) &&
      line.length <= 55
    ) {
      pendingItemName = line;
    } else {
      pendingItemName = null;
    }
  }

  // Fallback: if no explicit GRAND TOTAL line matched, use subtotal if present
  if (detectedTotalCents === null && detectedSubtotalCents !== null) {
    detectedTotalCents = detectedSubtotalCents;
  }

  return {
    items,
    detectedTotalCents,
    detectedSubtotalCents,
  };
}

/**
 * Score how well an expense account matches a set of hint keywords + item tokens.
 */
function pickBestAccountByHints(expenseAccounts, hints, directTokens = []) {
  if (!expenseAccounts.length) return null;

  let best = null;
  let bestScore = 0;

  for (const acc of expenseAccounts) {
    const nameNorm = normalizeText(acc.name);
    const pathNorm = normalizeText(acc.fullPath || acc.name);
    const nameTokens = tokenize(acc.name);
    const pathTokens = tokenize(acc.fullPath || acc.name);

    let score = 0;

    // 1. Direct token overlap between item name and this account's own name (strongest!)
    for (const tok of directTokens) {
      if (tok.length < 3) continue;
      if (nameTokens.includes(tok)) {
        score += 38;
      } else if (nameNorm.includes(tok)) {
        score += 24;
      } else if (pathTokens.includes(tok)) {
        score += 12;
      }
    }

    // 2. Taxonomy / merchant hint matching (earlier hints in array are more specific)
    hints.forEach((hint, idx) => {
      const h = normalizeText(hint);
      if (!h) return;
      const specificityWeight = Math.max(10, 34 - idx * 5);

      if (nameNorm.includes(h) || nameTokens.some((t) => t.startsWith(h) || h.startsWith(t))) {
        score += specificityWeight;
      } else if (pathNorm.includes(h)) {
        score += Math.round(specificityWeight * 0.45);
      }
    });

    if (score > 0) {
      // Prefer leaf sub-accounts over parent umbrella accounts when both match
      if (Number(acc.depth || 0) > 0) score += 6;
      if (Number(acc.childCount || 0) === 0) score += 4;
    }

    if (score > bestScore) {
      bestScore = score;
      best = acc;
    }
  }

  return best && bestScore >= 12 ? { account: best, score: bestScore } : null;
}

/**
 * Find the best taxonomy category for an item name.
 */
function matchItemTaxonomy(itemName) {
  const norm = normalizeText(itemName);
  const tokens = new Set(tokenize(itemName));
  if (!norm) return null;

  let bestCat = null;
  let bestScore = 0;
  let matchedKeyword = '';

  for (const cat of ITEM_TAXONOMY) {
    let catScore = 0;
    let catKw = '';
    for (const kw of cat.keywords) {
      const kwNorm = normalizeText(kw);
      if (!kwNorm) continue;
      if (kwNorm.includes(' ')) {
        if (norm.includes(kwNorm)) {
          const s = 30 + kwNorm.length;
          if (s > catScore) {
            catScore = s;
            catKw = kw;
          }
        }
      } else if (tokens.has(kwNorm)) {
        const s = 26 + kwNorm.length;
        if (s > catScore) {
          catScore = s;
          catKw = kw;
        }
      } else if (kwNorm.length >= 4 && norm.includes(kwNorm)) {
        const s = 16 + kwNorm.length;
        if (s > catScore) {
          catScore = s;
          catKw = kw;
        }
      }
    }
    if (catScore > bestScore) {
      bestScore = catScore;
      bestCat = cat;
      matchedKeyword = catKw;
    }
  }

  return bestCat ? { category: bestCat, keyword: matchedKeyword, score: bestScore } : null;
}

/**
 * Parse OCR rows + categorize merchant and items against the active ledger's Chart of Accounts.
 */
export function parseReceiptOcr({
  rawText = '',
  rows = [],
  accounts = [],
  history = null,
  dateFormat = 'DMY',
} = {}) {
  const lines =
    Array.isArray(rows) && rows.length > 0
      ? rows.map((r) => (typeof r === 'string' ? r : String(r.text || ''))).filter(Boolean)
      : String(rawText || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

  const expenseAccounts = (accounts || []).filter(
    (a) => !a.isSystem && a.type === 'expense' && a.isActive !== false
  );
  const fallbackExpenseAccount = expenseAccounts[0] || null;
  const accountById = new Map(expenseAccounts.map((a) => [Number(a.id), a]));

  const merchant = extractMerchant(lines);
  const dateInfo = extractReceiptDate(lines, { dateFormat });
  const receiptNumber = extractReceiptNumber(lines);
  const { items: rawItems, detectedTotalCents } = extractLineItemsAndTotal(lines);

  // Build history lookup maps
  const itemHistory = history?.itemAccounts instanceof Map ? history.itemAccounts : new Map();
  const merchantHistory = history?.merchantAccounts instanceof Map ? history.merchantAccounts : new Map();

  // Resolve merchant-level account suggestion
  let merchantAccount = null;
  let merchantMatchReason = '';

  if (merchant.name) {
    const normMerchant = normalizeText(merchant.name);
    const histAccId = merchantHistory.get(normMerchant);
    if (histAccId && accountById.has(histAccId)) {
      merchantAccount = accountById.get(histAccId);
      merchantMatchReason = 'From your past receipts for this merchant';
    }
  }

  if (!merchantAccount && (merchant.categoryHints.length > 0 || merchant.name)) {
    const picked = pickBestAccountByHints(
      expenseAccounts,
      merchant.categoryHints,
      tokenize(merchant.name)
    );
    if (picked) {
      merchantAccount = picked.account;
      merchantMatchReason = `Matched merchant "${merchant.name || 'receipt'}"`;
    }
  }

  if (!merchantAccount && fallbackExpenseAccount) {
    merchantAccount = fallbackExpenseAccount;
    merchantMatchReason = 'Default expense account';
  }

  // Categorize every extracted line item
  const categorizedItems = rawItems.map((item) => {
    const normItem = normalizeText(item.itemName);
    const itemTokens = tokenize(item.itemName);

    let suggestedAccount = null;
    let matchReason = '';
    let categoryLabel = '';
    let confidence = 0.5;

    // 1. User's past receipts in this ledger (exact normalized item name)
    if (normItem && itemHistory.has(normItem)) {
      const histId = itemHistory.get(normItem);
      if (accountById.has(histId)) {
        suggestedAccount = accountById.get(histId);
        matchReason = 'Learned from your past receipts';
        confidence = 0.96;
      }
    }

    // 2. Taxonomy + direct account-name matching against active ledger accounts/sub-accounts
    if (!suggestedAccount) {
      const taxMatch = matchItemTaxonomy(item.itemName);
      if (taxMatch) {
        categoryLabel = taxMatch.category.label;
        const picked = pickBestAccountByHints(
          expenseAccounts,
          taxMatch.category.accountHints,
          itemTokens
        );
        if (picked) {
          suggestedAccount = picked.account;
          matchReason = `Matched "${taxMatch.keyword}" → ${taxMatch.category.label}`;
          confidence = Math.min(0.92, Number((0.6 + picked.score / 120).toFixed(2)));
        }
      } else {
        // Direct match against user's custom account names (e.g. "Cycling", "Books")
        const directPicked = pickBestAccountByHints(expenseAccounts, [], itemTokens);
        if (directPicked && directPicked.score >= 24) {
          suggestedAccount = directPicked.account;
          matchReason = `Matched account name "${directPicked.account.name}"`;
          confidence = 0.8;
        }
      }
    }

    // 3. Fallback to merchant's suggested account
    if (!suggestedAccount && merchantAccount) {
      suggestedAccount = merchantAccount;
      matchReason = merchant.name
        ? `Default for ${merchant.name}`
        : 'Default expense account';
      confidence = 0.45;
    }

    return {
      itemName: item.itemName,
      quantity: item.quantity,
      unitPriceCents: item.unitPriceCents,
      lineTotalCents: item.lineTotalCents,
      suggestedAccountId: suggestedAccount ? suggestedAccount.id : null,
      suggestedAccountCode: suggestedAccount ? suggestedAccount.code : '',
      suggestedAccountName: suggestedAccount ? suggestedAccount.fullPath || suggestedAccount.name : '',
      categoryLabel,
      matchReason,
      confidence,
    };
  });

  const itemsSumCents = categorizedItems.reduce((sum, it) => sum + it.lineTotalCents, 0);
  const discrepancyCents =
    detectedTotalCents !== null && categorizedItems.length > 0
      ? detectedTotalCents - itemsSumCents
      : null;

  const suggestedDescription = merchant.name
    ? `${merchant.name} receipt`
    : categorizedItems.length > 0
      ? `Scanned receipt (${categorizedItems.length} item${categorizedItems.length === 1 ? '' : 's'})`
      : 'Scanned receipt';

  return {
    merchant: merchant.name,
    merchantConfidence: merchant.confidence,
    merchantSuggestedAccountId: merchantAccount ? merchantAccount.id : null,
    merchantSuggestedAccountName: merchantAccount ? merchantAccount.fullPath || merchantAccount.name : '',
    merchantMatchReason,
    receiptDate: dateInfo ? dateInfo.date : '',
    receiptDateRaw: dateInfo ? dateInfo.raw : '',
    receiptDateConfidence: dateInfo ? dateInfo.confidence : 0,
    receiptNumber,
    suggestedDescription,
    items: categorizedItems,
    itemsSumCents,
    detectedTotalCents,
    discrepancyCents,
    totalMatches: discrepancyCents === 0,
    lineCount: lines.length,
  };
}
