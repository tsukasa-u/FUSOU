use proc_macro::TokenStream;
use quote::quote;
use syn::DeriveInput;

pub fn generate_encode(ast: &DeriveInput) -> Result<TokenStream, syn::Error> {
    match ast.data {
        syn::Data::Struct(_) => {
            let struct_name = &ast.ident;
            let (impl_generics, type_generics, where_clause) = ast.generics.split_for_impl();

            let expanded = quote! {
                impl #impl_generics TraitForEncode for #struct_name #type_generics #where_clause {}
            };

            Ok(TokenStream::from(expanded))
        }
        _ => Err(syn::Error::new_spanned(
            &ast.ident,
            "#[derive(TraitForEncode)] is only defined for structs, not for enums or unions, etc.",
        )),
    }
}
