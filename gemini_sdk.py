
import os
from dotenv import load_dotenv
from google import genai

# Load environment variables
load_dotenv()

# Get Gemini API key
api_key = os.getenv("GEMINI_API_KEY")

if not api_key:
    raise ValueError(
        "Gemini API key is missing! Check your .env file."
    )

# Initialize Gemini client
client = genai.Client(api_key=api_key)

MODEL = "gemini-3.5-flash-lite"


def start_chat():

    # Get user's name
    name = input("Enter your name: ").strip()

    if not name:
        name = "User"

    print(f"\nWelcome {name}!")
    print("\nAsk me anything. Type 'exit' to quit.")

    # Conversation memory
    previous_interaction_id = None

    while True:

        # Get user input
        question = input(f"\n{name}: ").strip()

        # Exit chatbot
        if question.lower() == "exit":
            print("\nAI: Goodbye! Have a great day!")
            break

        # Ignore empty input
        if not question:
            continue

        try:

            print("\nAI: ", end="", flush=True)

            # Create interaction
            if previous_interaction_id is None:

                response = client.interactions.create(
                    model=MODEL,
                    input=question
                )

            else:

                response = client.interactions.create(
                    model=MODEL,
                    input=question,
                    previous_interaction_id=previous_interaction_id
                )

            # Save conversation ID
            previous_interaction_id = response.id

            # Display AI response
            print(response.output_text)

        except Exception as error:

            print("\nSomething went wrong:", error)


# Run chatbot
if __name__ == "__main__":
    start_chat()
