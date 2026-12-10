import os
from dotenv import load_dotenv

# Read variables from .env
load_dotenv()

# Retrieve the Gemini API key
api_key = os.getenv("gemini_api_key")

# Check whether the key exists
if api_key:
    print("Gemini API key loaded successfully!")
else:
    print("Gemini API key is missing!")