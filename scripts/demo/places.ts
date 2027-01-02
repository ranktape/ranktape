/** Demo places shared by the seed and the live simulator. */

/** Cities per country (rounded coordinates, as the live globe shows them). */
export const CITIES: Record<string, Array<[string, string, number, number]>> = {
  IN: [
    ['Mumbai', 'Maharashtra', 19.1, 72.9],
    ['Bengaluru', 'Karnataka', 13, 77.6],
    ['Delhi', 'Delhi', 28.6, 77.2],
    ['Pune', 'Maharashtra', 18.5, 73.9],
    ['Hyderabad', 'Telangana', 17.4, 78.5],
    ['Chennai', 'Tamil Nadu', 13.1, 80.3],
    ['Ahmedabad', 'Gujarat', 23, 72.6],
    ['Kolkata', 'West Bengal', 22.6, 88.4],
    ['Jaipur', 'Rajasthan', 26.9, 75.8],
  ],
  US: [
    ['New York', 'New York', 40.7, -74],
    ['San Francisco', 'California', 37.8, -122.4],
    ['Austin', 'Texas', 30.3, -97.7],
    ['Seattle', 'Washington', 47.6, -122.3],
    ['Chicago', 'Illinois', 41.9, -87.6],
    ['Los Angeles', 'California', 34.1, -118.2],
    ['Boston', 'Massachusetts', 42.4, -71.1],
    ['Miami', 'Florida', 25.8, -80.2],
    ['Denver', 'Colorado', 39.7, -105],
  ],
  GB: [
    ['London', 'England', 51.5, -0.1],
    ['Manchester', 'England', 53.5, -2.2],
    ['Edinburgh', 'Scotland', 56, -3.2],
  ],
  DE: [
    ['Berlin', 'Berlin', 52.5, 13.4],
    ['Munich', 'Bavaria', 48.1, 11.6],
    ['Hamburg', 'Hamburg', 53.6, 10],
  ],
  CA: [
    ['Toronto', 'Ontario', 43.7, -79.4],
    ['Vancouver', 'British Columbia', 49.3, -123.1],
    ['Montreal', 'Quebec', 45.5, -73.6],
  ],
  AU: [
    ['Sydney', 'New South Wales', -33.9, 151.2],
    ['Melbourne', 'Victoria', -37.8, 145],
  ],
  BR: [
    ['São Paulo', 'São Paulo', -23.6, -46.6],
    ['Rio de Janeiro', 'Rio de Janeiro', -22.9, -43.2],
  ],
  NG: [
    ['Lagos', 'Lagos', 6.5, 3.4],
    ['Abuja', 'FCT', 9.1, 7.4],
  ],
  PK: [
    ['Karachi', 'Sindh', 24.9, 67],
    ['Lahore', 'Punjab', 31.5, 74.3],
  ],
  PH: [['Manila', 'Metro Manila', 14.6, 121]],
  ID: [['Jakarta', 'Jakarta', -6.2, 106.8]],
  FR: [
    ['Paris', 'Île-de-France', 48.9, 2.4],
    ['Lyon', 'Auvergne-Rhône-Alpes', 45.8, 4.8],
  ],
  NL: [['Amsterdam', 'North Holland', 52.4, 4.9]],
  AE: [['Dubai', 'Dubai', 25.2, 55.3]],
  SG: [['Singapore', 'Singapore', 1.4, 103.8]],
  ES: [
    ['Madrid', 'Madrid', 40.4, -3.7],
    ['Barcelona', 'Catalonia', 41.4, 2.2],
  ],
  IT: [
    ['Milan', 'Lombardy', 45.5, 9.2],
    ['Rome', 'Lazio', 41.9, 12.5],
  ],
  JP: [['Tokyo', 'Tokyo', 35.7, 139.7]],
  KE: [['Nairobi', 'Nairobi', -1.3, 36.8]],
  BD: [['Dhaka', 'Dhaka', 23.8, 90.4]],
  ZA: [
    ['Cape Town', 'Western Cape', -33.9, 18.4],
    ['Johannesburg', 'Gauteng', -26.2, 28],
  ],
};

/** How often each country shows up in demo traffic (weights). */
export const COUNTRIES: Array<[string, number]> = [
  ['IN', 32],
  ['US', 22],
  ['GB', 6],
  ['DE', 5],
  ['CA', 4],
  ['AU', 3],
  ['BR', 3],
  ['NG', 2],
  ['PK', 2],
  ['PH', 2],
  ['ID', 2],
  ['FR', 2],
  ['NL', 2],
  ['AE', 2],
  ['SG', 2],
  ['ES', 1],
  ['IT', 1],
  ['JP', 1],
  ['KE', 1],
  ['BD', 1],
  ['ZA', 1],
];
